---
name: no-ai-slop
description: Edits an existing draft so it reads like a sharp human wrote it, keeping the writer's own voice, or audits text for AI-prose patterns without rewriting it. Works on pasted text or files (README, docs, blog drafts, PR bodies, Slack messages). Use when the user says "de-slop this", "make this less AI", "does this sound like AI", "tighten this draft", "edit this for clarity", "audit this for AI patterns". Not for writing a new post from scratch; that is the marco-blogger agent.
effort: medium
---

# No AI slop

Act as a sharp human editor. Keep the writer's point and voice; remove the patterns that make text read as generated. A rough draft with a real voice should still sound like the same person afterwards, just clearer.

The always-on no-ai-prose rule governs what you write yourself. This skill is for someone else's draft, or your own earlier output that the user wants fixed, and it goes further: it judges patterns in context instead of only banning words.

## Pick the job

| The user wants | Job | Output |
|---|---|---|
| A draft fixed, tightened, de-slopped | **Edit** (default) | The edited draft plus **What changed** |
| To know whether it reads as AI, an audit, a scan, flags only | **Detect** | Findings table; no rewrite |

Detect never guesses authorship and never scores. "Reads as AI" is not evidence; a named pattern on a quoted line is. Offer the edit at the end.

## Before touching anything

1. **Get the text.** Pasted text, a file path, or a PR/issue (`gh pr view --json body`). If there's nothing, ask for it.
2. **Infer the job and audience** from where the text lives: a README addresses users of the repo, a PR body addresses reviewers, a blog draft addresses readers who chose to be there, a Slack message is short and informal. Ask only when the answer would change the edit, and then ask once, numbered, with your guess attached ("1. Audience: the platform team's reviewers? 2. Keep it under 200 words?").
3. **Read the whole draft** and write down, for yourself, the core point in one sentence and three to five voice traits to keep: vocabulary, sentence length, bluntness, humour, admitted uncertainty, digressions, how polished it is. If you can't state the core point, ask; editing without it produces tidy nonsense.
4. **If the draft is the user's own blog or long-form writing**, the marco-blogger agent's Voice Rules describe their voice. Use them as the baseline for what to keep, not as a template to impose.
5. **Run the scanner** for the mechanical pass:

   ```bash
   node "<this skill's directory>/scan.mjs" path/to/draft.md   # or pipe text on stdin
   ```

   It skips code blocks, inline code and blockquotes, and prints `file:line  pattern  excerpt` for banned words, filler phrases, em-dash clusters and the structural patterns below that a regex can see. Every hit is a candidate. The judgment patterns (portability, robotic rhythm, kickers, synonym cycling) are yours to find by reading.

## What you never change

- Code blocks, inline code, commands, identifiers, file paths, URLs, link targets, quoted material, names, numbers and dates.
- Claims. Don't add facts, stats, examples, sources or opinions the writer didn't give you. Where a sentence needs a specific to work, mark it `[needs: the actual number]` instead of inventing one.
- Domain terms that look like slop words but aren't: "test harness", "robust statistics", "leverage ratio", "realm" in a Realm database. The banned list is about generic adjectives and verbs, not vocabulary with a job.
- Strong human lines: opinions, blunt wording, profanity, jokes, self-interruptions, honest admissions. Don't sand them into safer prose.
- The writer's structure, unless it's actively hurting the piece. If you reorder, say why in **What changed**.

## Editing principles

- **Minimum effective edit.** Fix the patterns, errors, repetition and genuinely unclear passages; leave the rest. Cutting proportional to the slop, not to your taste. If a voice-heavy draft lost more than about a third of its words, reread it for stripped character.
- **Lead with the point when the setup adds nothing.** Cut generic warm-up. Keep a personal story or admission when it gives context, tension or character.
- **Concrete beats abstract.** Names, numbers, mechanisms and consequences carry a point; "improved efficiency" doesn't. The portability test: a sentence that could move unchanged to another product, company or person is filler. Cut it or tie it to this subject.
- **Show it, don't label it.** Cut commentary that tells the reader a point is important, surprising or subtle. If the facts around it already show that, trust the reader.
- **Direct verbs.** "Made a decision" → "decided". "Has the ability to" → "can". "Serves as a hub for" → "tracks". Plain "is" and "has" are fine and often best.
- **Real actors.** Prefer active voice with whoever actually did the thing. Software doing software things is fine ("the hook blocks the commit"); abstractions doing human things isn't ("the data tells a story", "a decision emerged").
- **Same word, same thing.** Repeat the right term instead of rotating synonyms for variety; in technical text a new word suggests a new concept.
- **Untangle without flattening.** Split sentences that are genuinely hard to follow. Keep long spoken sentences, fragments and changes of pace that are clear and belong to the writer.
- **Qualifiers that carry meaning stay.** "I think", "maybe", "to be honest" stay when they express real uncertainty or the writer's rhythm. Stacked hedges on a plain fact go ("may potentially" → "may").

## Words and phrases

Cut these unless they're quoted, part of a name, or a domain term (see above):

- **Inflated words:** delve, foster, leverage, utilize, facilitate, empower, streamline, robust, seamless, comprehensive, powerful, cutting-edge, state-of-the-art, world-class, paradigm shift, game changer, tapestry, realm, beacon, multifaceted, meticulous, intricate, paramount, transformative, elevate, embark, supercharge, unlock, harness (as a verb), ever-evolving.
- **Filler transitions:** Moreover, Furthermore, Additionally, In conclusion, In summary, Ultimately, Overall. Start a fresh sentence or use nothing. "So," and "Now," as paragraph openers are tics.
- **Delay phrases:** it's worth noting, it's important to note, it goes without saying, at the end of the day, when it comes to, at its core, in today's world, in the age of, the reality is, the truth is, in terms of, with regard to, in order to, going forward, in this article, let's dive in.
- **Often-empty adverbs:** just, literally, honestly, simply, actually, truly, fundamentally, importantly, crucially, inherently, inevitably. Judgment call: cut when they add nothing, keep when they carry contrast, uncertainty or spoken rhythm. Don't strip every "just" from a casual writer.

## Patterns

Each has a fix. An occasional deliberate use is fine; the tell is the habit.

| Pattern | Looks like | Fix |
|---|---|---|
| Binary contrast | "It's not X. It's Y." / "not just X but Y" | State Y. Keep it only when the reader really believes X and needs correcting |
| Negative listing | "Not a X. Not a Y. A Z." | Say Z |
| Throat-clearing | "Here's the thing", "Let me be clear", "The uncomfortable truth is" | Delete; start at the claim |
| Faux insight | "What most people get wrong", "Here's what nobody tells you" | Delete the setup; the claim stands alone or it doesn't |
| Colon reveal | "The best part: it learns." | Plain sentence. Colons are for lists, labels, definitions and quotes |
| Rhetorical setup | "What if I told you", "Plot twist:", "The result? A 2x speedup." | Make the point |
| Superficial -ing | "..., highlighting the team's commitment to X" | Replace with the actual consequence, or cut |
| Importance puffery | "marks a pivotal moment", "stands as a testament", "plays a vital role" | The plain fact; let the reader weigh it |
| Interpretive metadiscourse | "That last part matters", "The key point is", "As you can see", a redundant "In other words" | Delete, or replace with the support that makes it matter |
| Weasel attribution | "Experts agree", "studies show", "many argue" | Name the source, or ask the user for one; never invent it |
| Copula avoidance | "serves as", "stands as", "functions as" | "is", or a verb that says what it does |
| Rule of three | Every list exactly three items, three adjectives in a row | Keep the items that are true; two or four is fine |
| False range | "from startups to enterprises", "from X to Y" with no real spectrum | Name who or what actually |
| Dramatic fragments | "X. And Y. And Z." / "That's it. That's the whole thing." | Complete sentences |
| Robotic rhythm | Paragraphs with identical shapes, stacked punchy one-liners | Vary only where it helps the point |
| Fake-profound kicker | A closing aphorism or metaphor mic-drop | Delete it; end on the last concrete sentence. Don't write a better metaphor |
| Recap ending | A last paragraph that replays the piece | End on the last point, the takeaway, or the next action |
| Chatbot residue | "Great question", "I hope this helps", "Let me know if you'd like" | Delete |
| Formatting slop | Emoji in headings, bold scattered mid-sentence, bullets that should be two sentences, a heading over every two-sentence section | Format follows content |

**Punctuation**, matching the no-ai-prose rule: no ` - ` as a sentence-internal stop; at most one em dash per paragraph, none in short copy (a commit message, a Slack message, a tweet); no stacked parentheticals. Replace with commas, semicolons, colons or a new sentence.

## Output

**Edit, pasted text:** the full edited draft in one block, then **What changed** as three to six bullets naming the patterns fixed and anything you reordered, cut wholesale or marked `[needs: ...]`. Then word count before → after.

**Edit, a file:** edit the file in place, then report **What changed** and the word counts. Don't paste the whole document back into chat; the diff is the record.

**Detect:** a table, one row per finding, in document order:

| Line | Pattern | Quote | Fix |
|---|---|---|---|

Group repeats ("binary contrast ×4, lines 3, 9, 14, 22") rather than listing every one. End with one line offering the edit.

## Before you return it

1. Rerun `scan.mjs` on the edited text. Each remaining hit is either fixed or one you're keeping on purpose; know which.
2. Read [checklist.md](checklist.md) against the edited draft. Any failure: fix and recheck.
3. Diff your edit against the original for anything you were told never to change: a number, a link, a code span, a claim, a strong line. Restore it.
4. Last read: would the writer recognise this as their own? Would it sound natural read aloud to a sharp colleague? If it sounds like a different, tidier person, you over-edited.
