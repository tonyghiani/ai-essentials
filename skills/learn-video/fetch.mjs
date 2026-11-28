#!/usr/bin/env node
/**
 * Fetches what the learn-video skill reads: metadata, chapters, description
 * and the best caption track, written as one timestamped markdown transcript.
 *
 *   node fetch.mjs <url> [--out <dir>] [--lang <code>] [--comments <n>]
 *
 * Track choice: manual captions in the preferred language, then YouTube's
 * auto-captions in the video's original language (the `-orig` track, which is
 * speech recognition rather than machine translation), then any English track.
 *
 * Exit codes: 0 ok, 2 yt-dlp missing or failed, 3 no captions at all.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Paragraph length in the transcript; short enough that a timestamp locates a quote. */
const PARAGRAPH_MS = 30_000;
const COMMENT_MAX_CHARS = 600;

const fail = (code, message) => {
  console.error(message);
  process.exit(code);
};

const parseArgs = (argv) => {
  const args = { url: '', out: '', lang: '', comments: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--out') args.out = argv[++i];
    else if (flag === '--lang') args.lang = argv[++i];
    else if (flag === '--comments') args.comments = Number(argv[++i]);
    else args.url = flag;
  }
  if (!args.url) fail(2, 'usage: node fetch.mjs <url> [--out <dir>] [--lang <code>] [--comments <n>]');
  return args;
};

const ytDlp = (args) => {
  const result = spawnSync('yt-dlp', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error?.code === 'ENOENT') fail(2, 'yt-dlp is not installed: brew install yt-dlp (or pipx install yt-dlp)');
  if (result.status !== 0) fail(2, `yt-dlp failed:\n${result.stderr.trim().split('\n').slice(-5).join('\n')}`);
  return result.stdout;
};

const fetchMetadata = (url, comments) => {
  const extra = comments > 0
    ? ['--write-comments', '--extractor-args', `youtube:max_comments=${comments},all,0;comment_sort=top`]
    : [];
  return JSON.parse(ytDlp(['-J', '--no-playlist', '--no-warnings', ...extra, url]));
};

/**
 * The spoken language. On auto-dubbed videos the top-level `language` can name a
 * dub (Arabic for an English talk) and every dub gets its own `-orig` caption
 * track, so the original audio format, flagged "original" with the highest
 * language preference, is the reliable source.
 */
const originalLanguage = (meta) => {
  const audio = (meta.formats ?? []).filter((format) => format.language && format.acodec && format.acodec !== 'none');
  const original = audio.find((format) => /\boriginal\b/.test(format.format_note ?? ''))
    ?? audio.toSorted((a, b) => (b.language_preference ?? -1) - (a.language_preference ?? -1))[0];
  return (original?.language ?? meta.language ?? '').split('-')[0];
};

/** @returns {{ lang: string, kind: 'manual' | 'auto' } | null} */
const pickTrack = (meta, preferred) => {
  const manual = Object.keys(meta.subtitles ?? {}).filter((key) => key !== 'live_chat');
  const auto = Object.keys(meta.automatic_captions ?? {});
  const original = originalLanguage(meta);
  const wanted = [preferred, original, 'en'].filter(Boolean);

  for (const lang of wanted) {
    const hit = manual.find((key) => key === lang || key.startsWith(`${lang}-`));
    if (hit) return { lang: hit, kind: 'manual' };
  }
  for (const lang of [...wanted.map((lang) => `${lang}-orig`), ...wanted]) {
    if (auto.includes(lang)) return { lang, kind: 'auto' };
  }
  if (manual.length > 0) return { lang: manual[0], kind: 'manual' };
  return null;
};

const downloadTrack = (url, track, dir) => {
  ytDlp([
    '--skip-download', '--no-playlist', '--no-warnings', '--quiet',
    track.kind === 'manual' ? '--write-subs' : '--write-auto-subs',
    '--sub-langs', track.lang, '--sub-format', 'json3',
    '-o', join(dir, 'captions.%(ext)s'), url,
  ]);
  const file = readdirSync(dir).find((name) => name.startsWith('captions.') && name.endsWith('.json3'));
  if (!file) fail(3, `yt-dlp wrote no json3 file for ${track.lang}`);
  return JSON.parse(readFileSync(join(dir, file), 'utf8'));
};

const clock = (ms) => {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = String(Math.floor((total % 3600) / 60)).padStart(h > 0 ? 2 : 1, '0');
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
};

/**
 * json3 events carry word segments with offsets. Line breaks arrive as their own
 * "\n" segments and are the only separator between some words, so they become
 * spaces instead of being dropped.
 */
const words = (captions) =>
  (captions.events ?? []).flatMap((event) =>
    (event.segs ?? [])
      .map((seg) => ({ ms: event.tStartMs + (seg.tOffsetMs ?? 0), text: seg.utf8.replace(/\s+/g, ' ') }))
      .filter((word) => word.text !== ''),
  );

const paragraphs = (timedWords, chapters) => {
  const boundaries = new Set(chapters.map((chapter) => Math.round(chapter.start_time * 1000)));
  const chapterAt = (ms) => chapters.findLast((chapter) => chapter.start_time * 1000 <= ms);
  const blocks = [];
  let current = null;

  for (const word of timedWords) {
    const chapter = chapterAt(word.ms);
    const crossesChapter = current && chapter && chapter !== current.chapter;
    const tooLong = current && word.ms - current.ms >= PARAGRAPH_MS && /[.?!]$/.test(current.text.trim());
    // Auto-captions have no punctuation, so they break here instead.
    const hardLimit = current && word.ms - current.ms >= PARAGRAPH_MS * 1.5;
    if (!current || crossesChapter || tooLong || hardLimit || boundaries.has(word.ms)) {
      current = { ms: word.ms, chapter, text: '' };
      blocks.push(current);
    }
    current.text += word.text;
  }
  return blocks.map((block) => ({ ...block, text: block.text.replace(/\s+/g, ' ').trim() }));
};

const render = (meta, track, blocks, url) => {
  const chapters = meta.chapters ?? [];
  const published = meta.upload_date?.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') ?? 'unknown';
  const lines = [
    `# ${meta.title}`,
    '',
    `- url: ${meta.webpage_url ?? url}`,
    `- id: ${meta.id}`,
    `- channel: ${meta.channel ?? meta.uploader ?? 'unknown'}`,
    `- published: ${published}`,
    `- duration: ${clock((meta.duration ?? 0) * 1000)}`,
    `- captions: ${track.kind} (${track.lang})${track.kind === 'auto' ? '; speech recognition, so names and jargon may be misheard' : ''}`,
    '',
    '## Description',
    '',
    (meta.description ?? '').trim() || '(none)',
    '',
  ];

  if (chapters.length > 0) {
    lines.push('## Chapters', '', ...chapters.map((chapter) => `- [${clock(chapter.start_time * 1000)}] ${chapter.title}`), '');
  }

  lines.push('## Transcript', '');
  let lastChapter = null;
  for (const block of blocks) {
    if (block.chapter && block.chapter !== lastChapter) {
      lines.push(`### ${block.chapter.title}`, '');
      lastChapter = block.chapter;
    }
    lines.push(`[${clock(block.ms)}] ${block.text}`, '');
  }

  const comments = (meta.comments ?? []).filter((comment) => comment.parent === 'root');
  if (comments.length > 0) {
    lines.push('## Top comments', '');
    for (const comment of comments) {
      const flags = [comment.is_pinned && 'pinned', comment.author_is_uploader && 'uploader'].filter(Boolean).join(', ');
      const text = comment.text.replace(/\s+/g, ' ').slice(0, COMMENT_MAX_CHARS);
      lines.push(`- ${comment.author} (${comment.like_count ?? 0} likes${flags ? `, ${flags}` : ''}): ${text}`);
    }
    lines.push('');
  }
  return lines.join('\n');
};

const main = () => {
  const args = parseArgs(process.argv.slice(2));
  const meta = fetchMetadata(args.url, args.comments);
  const dir = args.out || join(tmpdir(), 'learn-video', meta.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'metadata.json'), JSON.stringify(meta, null, 2));

  const track = pickTrack(meta, args.lang);
  if (!track) {
    fail(3, `no captions for ${meta.id} ("${meta.title}"); metadata written to ${join(dir, 'metadata.json')}`);
  }

  const timedWords = words(downloadTrack(args.url, track, dir));
  const markdown = render(meta, track, paragraphs(timedWords, meta.chapters ?? []), args.url);
  const transcriptPath = join(dir, 'transcript.md');
  writeFileSync(transcriptPath, markdown);

  const wordCount = timedWords.map((word) => word.text).join('').split(/\s+/).filter(Boolean).length;
  console.log(JSON.stringify({
    transcript: transcriptPath,
    title: meta.title,
    duration: clock((meta.duration ?? 0) * 1000),
    captions: `${track.kind}:${track.lang}`,
    chapters: (meta.chapters ?? []).length,
    words: wordCount,
    approxTokens: Math.round(wordCount * 1.35),
  }, null, 2));
};

main();
