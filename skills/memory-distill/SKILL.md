---
name: memory-distill
description: Turn logged correction signals into durable memory files. Reads the correction log (written automatically by the log-correction-signal hook in Claude Code, Cursor and Codex whenever Marco corrects the assistant or states a preference), plus the failed-check log, lessons from accepted review comments and overruled decisions, groups recurring themes, and proposes a memory, hook, rule, eval or skill gotcha for each, for approval. Invoke when the user says "distill memory", "update your memory", "what have you learned", or after a stretch of work where preferences came up.
effort: low
---

# Memory distill

The `log-correction-signal` hook captures every prompt where Marco corrected behaviour or stated a preference, at zero token cost. This skill turns that raw log into memory files. Run it periodically, not every session.

## Why it works this way

Auto-extracting memories at the end of every session burns tokens and produces low-grade noise ("user wanted the button blue"). Corrections are the high-signal moments: they mark where the assistant's default diverged from what Marco actually wants. Logging is free; distilling is deliberate.

## Workflow

### Step 1 — Read the log

```bash
ai-work logs corrections
# Older entries from before the hooks were shared across tools, if the file still exists:
cat ~/.claude/memory-signal.jsonl 2>/dev/null
```

Each line is `{ at, cwd, session, prompt, hits }`. If the output is empty, say so and stop; don't invent memories.

### Step 1b — Read the other signal sources

Corrections are one source. Four more feed the same pass:

- **Failed checks:** `ai-work logs failures`, written by the Stop-hook gate. Each line is `{ at, repo, session, check, excerpt }`. A check that fails the same way across sessions is a missing rule, not bad luck.
- **Lessons from review comments:** `ai-work logs lessons`, the lessons log written when a reviewer's comment on the agent's own PR was accepted. Each line is `{ at, source, route, text, ref }`. The `route` is the recorder's proposed destination; check it against the table below rather than taking it as given. A single lesson is enough for a theme: a human reviewer already had to say it once.
- **Review-bot comments on the agent's PRs:** `bot-comments.jsonl` in the state directory, written by `ai-work line --bot-comments` run inside the repo the PRs belong to. Each line is `{ repo, pr, url, bot, path, at, body, reply, outcome }`; `outcome` is `accepted` (the code under the comment changed), `pushed-back` (the user replied and the code stayed) or `unanswered`. Group the comments into classes by what they ask for, not by wording. A class with three or more `accepted` comments across at least two PRs is a theme: the agent keeps shipping something the bot keeps flagging, so the check belongs before the PR opens. Route it with the table below, preferring `lint-rule`, then a line in the `convention-checker` or `reviewer` agent's checklist, then `skill-gotcha`. A class that is mostly `pushed-back` is the bot's noise, not a theme: name it in the proposal so the user can ignore it. Lessons recorded with `--source bot` are the same signal arriving one comment at a time. When the export is older than the last two weeks of agent PRs, ask the user to rerun the command first.
- **Learnings from videos and talks:** notes in `${AI_LEARNINGS_DIR:-$HOME/learnings}/`, written by the learn-video skill. Read the `Setup candidates` table of each note and take the rows with status `open`. Each row names a learning, a proposed route and a target; like a review lesson, check the route against the table below. These are outside knowledge, not corrections, so one candidate is enough for a theme, but only if it would change what the agent does in this user's work; a fact worth knowing stays in the note.
- **Decisions the user overruled:** `ai-decisions list` shows precedents marked contradicted. Each is evidence that a habit stopped fitting.

If a source is empty, skip it. `ai-work logs errors` lists hook crashes, which are worth a look too.

### Step 2 — Read what's already stored

Memory lives per-project at `~/.claude/projects/<slug>/memory/`. Read the relevant `MEMORY.md` index and any file that might already cover a theme. You are updating, not appending duplicates.

If Claude Code's automatic memory consolidation is on (Auto-dream, shown in `/memory`; you cannot see that setting, so ask the user once and remember the answer as a memory), it already merges and prunes memory files. Leave deduplication of existing memories to it, and spend this pass on the themes that belong somewhere memory cannot enforce: hooks, deny rules, path rules, lint rules, evals and skill gotchas. Still write a memory when a theme's destination is memory.

### Step 3 — Group into themes

Cluster the raw prompts and lessons. A theme needs **at least two independent occurrences**, one very explicit standing instruction ("from now on…"), or one accepted review-comment lesson. Discard:

- One-off task corrections with no general rule ("no, the other file")
- Anything already covered by `CLAUDE.md`, a skill, or the repo's own docs
- Preferences derivable from the code itself (the `marco-code-style` skill covers style; don't duplicate it here)
- Facts the model reads from the repo on its own: the stack, the folder layout, which file to look in. Keep only what the code can't show, such as a legacy service nothing references

For each surviving theme, write down the **why**. A memory without a reason gets misapplied later.

### Step 4 — Propose, don't write

Present each candidate as:

```
### <slug>
**Type:** feedback | project | user | reference
**Claim:** <one line>
**Why:** <the reason it matters>
**Signals:** <how many entries across sources back the theme>
**Evidence:** <2-3 quoted fragments from the log, with dates>
**Action:** new file | update <existing-file.md> | supersedes <old-file.md>
**Destination:** memory | instruction line | path rule | lint rule | hook or deny rule | skill gotcha | reviewer checklist | eval task | precedent
```

Then ask which to keep, using a numbered list so a numbered reply maps by index.

### Step 5 — Write approved memories

One fact per file, frontmatter as required:

```markdown
---
name: <kebab-slug>
description: <one line, used for recall relevance>
metadata:
  type: user | feedback | project | reference
---

<the fact>

**Why:** <reason>
**How to apply:** <concrete trigger and behaviour>

Related: [[other-memory-slug]]
```

Add or update the one-line pointer in `MEMORY.md`. Delete memories the log shows are now wrong.

### Step 6 — Prune the log

After distilling, archive the consumed lines so the next run starts clean:

```bash
ai-work logs corrections --archive > /dev/null
ai-work logs lessons --archive > /dev/null
# Learning notes are not archived: set each consumed setup candidate's Status to promoted or rejected in its note.
[ -f ~/.claude/memory-signal.jsonl ] && mv ~/.claude/memory-signal.jsonl ~/.claude/memory-signal.$(date +%Y%m%d).jsonl.bak
```

Report how many signals you read, how many themes survived, and how many memory files changed.

## Where each theme goes

Match the theme to the cheapest place that enforces it, following the docs' split between instructed and enforced:

| The theme | Destination |
|---|---|
| A preference with exceptions | A memory file, or one line in the global instructions if it applies everywhere |
| A rule with zero exceptions about what the agent does (never edit generated files, always run the formatter) | A hook or deny rule, not a memory |
| A rule with zero exceptions a linter can see in the code | A lint rule |
| A convention that holds only for some paths or file types | A path-scoped rule |
| A multi-step procedure repeated across sessions | A skill, or an edit to an existing one |
| A procedure an existing skill keeps getting wrong | A gotcha in that skill |
| A defect a reviewer reading the diff can see but no linter can | A line in the `reviewer` or `convention-checker` agent's checklist |
| A failure class that keeps recurring (same check failing across sessions) | An eval task, so a regression is caught |
| A decision the user keeps making the same way for the same situation | A precedent: `ai-decisions add --class ... --situation ... --decision ... --why ...` |

Propose the destination with each theme in step 4. Never write a hook, deny rule or precedent without approval.

## Guardrails

- Never write a memory that contradicts an existing one without explicitly proposing to supersede it.
- Never store secrets, tokens, or file contents from the log.
- Word proposed rules and memories plainly, with the reason beside them. No `IMPORTANT`, capitals or exclamation marks: current models over-apply shouted rules, which costs extra tool calls and worse results. A rule that must never be broken goes to a hook or deny rule, not louder prose.
- When the destination is an edit to a skill, propose the workflow step and its reason, not exact commands, flags or scripts the model would pick correctly itself. Current models need the process, and implementation detail in a skill goes stale on the next model upgrade. Keep a command only when getting it wrong has a cost the model cannot see (a destructive flag, a required order).
- If a "correction" was actually the assistant being wrong once (not a standing preference), skip it. Memory is for durable facts.
