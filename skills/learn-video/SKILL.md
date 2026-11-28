---
name: learn-video
description: Extracts the learnings from a YouTube video (talk, tutorial, podcast, conference session) into a condensed note the user keeps, with every claim linked to its timestamp, and flags which learnings could become a rule, skill, memory or eval in their agent setup. Fetches metadata, chapters and the transcript with yt-dlp. Use when the user shares a YouTube link and says "extract the learnings", "what are the takeaways", "summarise this talk", "condense this video", "save what's useful from this", or asks a question to answer from a video.
effort: medium
---

# Learn video

Turn a video into a note worth rereading: the claims, techniques and numbers that are new or useful to the user, each traceable to the second it was said. Not a summary of everything said; a filter for what's worth keeping.

Notes live in `${AI_LEARNINGS_DIR:-$HOME/learnings}/`, one file per video, with an `INDEX.md` listing them. The memory-distill skill reads their setup candidates later, so a learning can move from a note into a rule, skill or memory without retyping it.

## Step 1: Fetch

```bash
node "<this skill's directory>/fetch.mjs" "<url>" --out "<scratch dir>/<video id>" [--lang it] [--comments 30]
```

It prints a JSON summary (transcript path, duration, caption source, word count, approximate tokens) and writes `transcript.md`: metadata, description, chapters, then the transcript in timestamped paragraphs grouped under chapter headings. `metadata.json` beside it has everything else yt-dlp knows.

- Use `--comments 30` for tutorials and technical talks: pinned and uploader comments often carry corrections, errata and links the video mentions.
- `--lang` only when the user wants a specific caption language; by default the script takes manual captions first, then the original-language auto-captions.
- **Exit 2:** yt-dlp is missing or failed. Missing: tell the user `brew install yt-dlp`. Failed on a sign-in or age wall: say so; don't try cookies without asking, since `--cookies-from-browser` reads the user's browser session.
- **Exit 3, no captions:** stop and say so. Offer local transcription only if the user wants it (`brew install ffmpeg whisper-cpp`, then `yt-dlp -x` and transcribe). Never write learnings from the title and description alone.
- **A playlist or channel URL:** the script takes one video. List the videos (`yt-dlp --flat-playlist --print "%(id)s %(title)s" <url>`) and ask which ones, then run this skill once per video.

## Step 2: Frame before reading

If the user said what they care about ("what does she say about evals"), that's the filter: extract only what bears on it and say what you left out. Otherwise the filter is: what would change how the user works or thinks, judged against their role, stack and interests as their instructions and memory describe them. Restating things they already know is noise.

Check `INDEX.md` for a note on the same video. If one exists, update it rather than writing a second.

## Step 3: Read the transcript

- **Up to about 40k tokens** (roughly three hours of speech): read the whole `transcript.md`.
- **Longer:** split by chapter groups of about 30k tokens and give each group to an Explore agent with the same filter from step 2. Each one returns candidate learnings with timestamps and quotes. Merge them, dropping duplicates across chunks.

While reading:

- Auto-captions are speech recognition with no punctuation. Names, libraries and jargon are often misheard ("Llama 270b" for "Llama 2 70B"). Fix them from context, the description, chapters or comments, and fix them silently only when the correction is certain. Otherwise keep the transcript's spelling with `[sic?]`.
- Watch for what the speaker shows but doesn't say: "as you can see on this slide". You can't see it; note the gap instead of guessing what was on screen.
- Skip sponsor reads, channel housekeeping and repeated recaps.

## Step 4: Write the note

Path: `${AI_LEARNINGS_DIR:-$HOME/learnings}/<published date>-<kebab-slug>.md`, where the slug is three to six words from the title. Write the whole note in English, whatever the video's language.

```markdown
---
title: <video title>
source: youtube
url: <url>
channel: <channel>
published: <YYYY-MM-DD>
extracted: <today, YYYY-MM-DD>
duration: <h:mm:ss>
captions: manual | auto
tags: [<3-6 topic tags>]
---

# <video title>

<Two to four sentences: what the video argues and for whom, and whether it's worth watching in full or only certain chapters (name them with timestamps).>

## Learnings

1. **<The claim as one plain sentence.>** <Why it holds or how it works, in the speaker's reasoning, plus the evidence they gave: a number, a demo, an example.> [mm:ss](<url>&t=<seconds>s)
   - Strength: demonstrated | argued | asserted
2. ...

## Techniques

<Only when the video teaches a procedure: numbered steps, commands or code exactly as shown, each with its timestamp. Otherwise omit the section.>

## Quotes

<Up to three, verbatim from the transcript, each with its timestamp. Only lines worth quoting for their wording, not for their content (that's a learning).>

## Pushback

<Where the video is outdated, contradicted by something you know, unsupported, or selling something. One line each. Omit the section if there's nothing.>

## Setup candidates

| # | Learning | Route | Target | Status |
|---|---|---|---|---|
| 1 | <learning number and short label> | memory \| instruction line \| path rule \| lint rule \| hook \| skill \| skill gotcha \| eval | <existing skill or rule name, or "new"> | open |
```

Rules for the content:

- **Timestamps link to the paragraph that says it.** Use the `[mm:ss]` paragraph where the claim is made, as seconds in the URL (`&t=1234s`; for a `youtu.be` link use `?t=`).
- **Strength is honest.** *Demonstrated* means shown working on screen or backed by data in the video. *Argued* means reasoned through. *Asserted* means stated without support. Most talks are mostly argued.
- **Claims are the speaker's, labelled as such.** Your own judgment goes only in Pushback and in the opening paragraph's verdict.
- **Five to fifteen learnings** for an hour of dense content; fewer for a light one. If nothing clears the bar, write a short note saying so; that's a valid result.
- **Setup candidates only where one really fits:** a learning that would change how an agent works in the user's setup (a convention to enforce, a procedure worth a skill, a failure mode worth an eval, a gotcha for an existing skill). Most learnings are knowledge for the user and get no row. Name an existing skill or rule as the target when one covers the area; look at the installed skills list before writing "new". Never edit the setup from this skill; memory-distill promotes candidates after the user approves them.
- Follow the no-ai-prose rule. If the note reads like a marketing summary, run the no-ai-slop skill on it.

## Step 5: Index and report

Add one line to `${AI_LEARNINGS_DIR:-$HOME/learnings}/INDEX.md`, creating the file with a `# Learnings` heading if it doesn't exist:

```markdown
- [<title>](<file name>) — <channel>, <published>; <one-line hook>; tags: <tags>
```

Then reply with the note path, the opening verdict, the learning headlines as a numbered list, and the setup candidates if there are any. Don't paste the whole note.

## Before you finish

1. Every quote appears word for word in `transcript.md` (grep it), apart from misheard-word fixes you flagged.
2. Every timestamp points to a paragraph that contains the claim; spot-check three.
3. No learning comes from the description, comments or your own knowledge without saying so.
4. The note has no section left empty; optional sections are omitted instead.
