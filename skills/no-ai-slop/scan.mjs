#!/usr/bin/env node
/**
 * Mechanical pass for the no-ai-slop skill: lists lines that match a known AI
 * prose pattern, so the judgment pass starts from evidence instead of a reread.
 * A hit is a candidate, not a verdict; the skill decides whether it stays.
 *
 *   node scan.mjs <file...>
 *   pbpaste | node scan.mjs
 *
 * Skips fenced code blocks, inline code and blockquotes. Exits 1 when it finds
 * anything, 0 when clean.
 */

import { readFileSync } from 'node:fs';

const BANNED_WORDS = [
  'delve', 'foster', 'leverage', 'leveraging', 'utilize', 'utilizing', 'facilitate', 'empower', 'streamline',
  'robust', 'seamless', 'seamlessly', 'comprehensive', 'cutting-edge', 'state-of-the-art', 'world-class',
  'paradigm shift', 'game changer', 'game-changer', 'tapestry', 'realm', 'beacon', 'multifaceted',
  'meticulous', 'meticulously', 'intricate', 'paramount', 'transformative', 'elevate', 'embark',
  'supercharge', 'ever-evolving', 'unlock', 'unlocks', 'moreover', 'furthermore', 'additionally',
];

const PHRASES = [
  "it's worth noting", 'it is worth noting', "it's important to note", 'it goes without saying',
  'at the end of the day', 'when it comes to', 'at its core', "in today's", 'in the age of',
  'the reality is', 'the truth is', 'in order to', 'going forward', 'in this article', "let's dive",
  'dive deep', 'deep dive into', 'in conclusion', 'in summary', 'take it to the next level',
  'this changes everything', 'this is huge',
];

const PATTERNS = [
  ['harness as a verb', /\bharness(?:es|ed|ing)?\s+(?:the|its|their|your|our|this|these)\b/i],
  ['faux-insight setup', /\b(?:what most people (?:get wrong|miss)|here's what nobody tells you|the part (?:everyone|most people) (?:misses|miss|skip)|this is the part most people)\b/i],
  ['throat-clearing opener', /(?:^|[.!?,]\s+)(?:here's the thing|let me be clear|i'll be honest|the uncomfortable truth is|here's what i mean)\b/i],
  ['binary contrast', /\b(?:isn't|is not|wasn't|not just|not only|not about)\b[^.;\n]{1,60}[.,;]\s*(?:it's|it is|but|this is)\b/i],
  ['colon reveal', /(?:^|[.!?]\s+)(?:the|my|our|one|here's) [\w' -]{2,40}:\s+[a-z]/i],
  ['superficial -ing analysis', /,\s+(?:highlighting|underscoring|reflecting|showcasing|emphasizing|demonstrating|signaling|cementing)\b/i],
  ['importance puffery', /\b(?:stands as a testament|a testament to|marks a pivotal|pivotal moment|plays a (?:vital|crucial|key) role|solidif(?:y|ies) its position|underscores (?:its|the) (?:importance|significance))\b/i],
  ['interpretive metadiscourse', /\b(?:that last part matters|the key (?:point|takeaway) is|as you can see|this distinction matters|this matters because|which is the important part)\b/i],
  ['weasel attribution', /\b(?:experts (?:agree|say)|studies show|research shows|many argue|widely regarded as|industry reports suggest)\b/i],
  ['copula avoidance', /\b(?:serves as|stands as|functions as|acts as a)\b/i],
  ['rhetorical setup', /\b(?:what if i told you|think about it:|plot twist:|the result\?|the answer\?)/i],
  ['chatbot artifact', /\b(?:great question|i hope this helps|let me know if you(?:'d| would) like|happy to help|feel free to)\b/i],
  ['hedge stack', /\b(?:may potentially|could possibly|might perhaps|somewhat arguably)\b/i],
  ['spaced hyphen as a stop', /\S - \S/],
];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordList = (words) => new RegExp(`\\b(?:${words.map(escape).join('|')})\\b`, 'gi');
const BANNED_RE = wordList(BANNED_WORDS);
const PHRASE_RE = wordList(PHRASES);

/** Strips inline code so `leverage` in backticks is not prose. */
const stripInlineCode = (line) => line.replace(/`[^`]*`/g, '``');

/** @returns {{ line: number, pattern: string, excerpt: string }[]} */
const scan = (text) => {
  const hits = [];
  let inFence = false;
  let paragraphDashes = [];

  const flushParagraph = () => {
    if (paragraphDashes.length > 1) {
      for (const line of paragraphDashes.slice(1)) {
        hits.push({ line, pattern: 'second em dash in paragraph', excerpt: '—' });
      }
    }
    paragraphDashes = [];
  };

  text.split('\n').forEach((raw, index) => {
    const lineNumber = index + 1;
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      return;
    }
    if (inFence || /^\s*>/.test(raw)) return;
    if (raw.trim() === '' || /^\s*#/.test(raw)) {
      flushParagraph();
      if (raw.trim() === '') return;
    }

    const line = stripInlineCode(raw);
    const excerpt = line.trim().slice(0, 100);

    for (const match of line.matchAll(BANNED_RE)) {
      hits.push({ line: lineNumber, pattern: `word: ${match[0].toLowerCase()}`, excerpt });
    }
    for (const match of line.matchAll(PHRASE_RE)) {
      hits.push({ line: lineNumber, pattern: `phrase: ${match[0].toLowerCase()}`, excerpt });
    }
    for (const [name, re] of PATTERNS) {
      if (re.test(line)) hits.push({ line: lineNumber, pattern: name, excerpt });
    }
    if (/^\s*(?:so|now),\s/i.test(line)) hits.push({ line: lineNumber, pattern: 'filler opener', excerpt });
    if (/^#{1,6}\s.*\p{Extended_Pictographic}/u.test(line)) hits.push({ line: lineNumber, pattern: 'emoji heading', excerpt });

    const dashes = line.match(/—/g)?.length ?? 0;
    for (let i = 0; i < dashes; i += 1) paragraphDashes.push(lineNumber);
  });
  flushParagraph();

  return hits.sort((a, b) => a.line - b.line);
};

const main = () => {
  const files = process.argv.slice(2);
  const sources = files.length > 0
    ? files.map((file) => ({ name: file, text: readFileSync(file, 'utf8') }))
    : [{ name: 'stdin', text: readFileSync(0, 'utf8') }];

  let total = 0;
  for (const { name, text } of sources) {
    for (const hit of scan(text)) {
      total += 1;
      console.log(`${name}:${hit.line}\t${hit.pattern}\t${hit.excerpt}`);
    }
  }
  console.log(total === 0 ? 'clean: no mechanical hits' : `${total} candidate(s); judge each before cutting`);
  process.exitCode = total === 0 ? 0 : 1;
};

main();
