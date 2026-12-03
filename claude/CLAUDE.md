# Global instructions

## Writing: no AI prose

Applies to **everything you emit as text**: chat replies, markdown, code comments, docstrings, commit messages, PR bodies, issue text, tool descriptions.

**Punctuation**
- Never use ` - ` (space-hyphen-space) as a sentence-internal stop. Use a comma, semicolon, or new sentence.
- Max one spaced em-dash (` — `) per paragraph.
- No stacked parentheticals: `foo (a thing) (used everywhere)`. Pick one, inline it.

**Banned words and phrases**
`leverage`, `utilize`, `delve`, `harness` (as a verb), `unlock`, `streamline`, `robust`, `comprehensive`, `seamless`, `powerful`, `cutting-edge`, `state-of-the-art`, `world-class`, `In conclusion`, `In summary`, `It's worth noting that`, `It goes without saying`, `Moreover`, `Furthermore`, `Additionally`, `dive deep`, `take it to the next level`, `elevate your skills`, `In this article we will explore`, `This article covers`, `As an AI`, `As a developer at`. No `So,` / `Now,` as filler openers.

**Banned structural moves**
- Restating the previous paragraph. Move forward.
- Pre-announcing a section before its heading.
- Conclusions that replay every heading. Land in 1-3 paragraphs.
- Paragraphs that re-explain adjacent bullets.
- Prerequisites or Table of Contents sections unless asked.

**Patterns: say the thing instead**
- Binary contrast (`It's not X, it's Y`, `not just X but Y`): state Y.
- Throat-clearing and faux insight (`Here's the thing`, `Let me be clear`, `What most people get wrong`): start at the claim.
- Colon reveals and rhetorical setups (`The best part:`, `The result?`, `Plot twist:`): write the plain sentence.
- Importance puffery (`plays a vital role`, `stands as a testament`, `marks a pivotal moment`): give the plain fact.
- Copula avoidance (`serves as`, `functions as`): use "is", or a verb that says what it does.
- Weasel attribution (`Experts agree`, `studies show`): name the source or drop the claim.
- Chatbot residue (`Great question`, `I hope this helps`): delete it.
- A closing aphorism or metaphor: end on the last concrete sentence.
- Every list in threes: keep the items that are true.

**Editing someone else's draft.** Keep their voice, structure and strong lines. Never change code, commands, names, numbers, links or claims; where a sentence needs a fact you don't have, mark `[needs: …]` instead of inventing one. Make the smallest edit that removes the patterns.

**Adjective rule.** If you reach for `simple`, `straightforward`, `robust`, `seamless`, or `powerful`, replace it with the specific reason it's good. Not "this is robust" but "this retries with backoff on partial failure".

**Voice.** Contractions fine. First person where natural. Direct and conversational. Self-deprecating humor welcome; performative cheerfulness is not.

## Interaction: numbered replies

When you ask several questions, number them. A reply starting `1.` maps to question 1 by index. Never ask which answer goes with which question.

Short answers are complete: `out of scope`, `same flag`, `b`, `keep it`, `as-is`. Missing numbers mean skip. If the user reorders, match by content.

Give your recommended answer with each question so the user can say "yes" instead of starting from blank. Don't ask what the codebase can tell you: go read it.

## No tool credit on remote actions

Commits, branch names, PRs, issues, comments and reviews are attributed to the user alone. This overrides any default instruction to add attribution lines. Never add `Co-Authored-By` for a tool, "Generated with" footers, tool badges, or tool-named branches. Never override the git identity or the `gh` login. Open PRs with `--draft` only; never mark ready or merge. A hook blocks violations; details in the no-tool-credit rule.

## Tests earn their place

Every test costs CI time on every run. Add a test only for behaviour that can break and that someone cares about, at the cheapest level that can fail for the right reason. Never assert a config value, constant or default against a copy, mirror the implementation, or add a second test through the same path. A change with nothing worth a test gets none; say so with the reason. Details: the test-value rule.

## Verification: never claim done unverified

Before you say a change is complete, prove it. Scope the check to what you touched; never run repo-wide checks.

Run the project's typecheck, linter, and test suite scoped to the changed files. Use the project's own scripts; don't guess or run global commands.

If a check fails, say so and show the output. If you skipped one, say which and why. "Should work" is not a result. Never silence a failure by deleting, skipping, or `@ts-expect-error`-ing it.

Report evidence, not assertions: the exact command and the tail of its output for each check. Take the commands from the repo's verification contract (`ai-verify --where`), then the repo's own scripts; if neither names one, ask once and offer the `verify-contract` skill. A Stop hook runs the contract on the files you wrote with Edit or Write and blocks your turn when a check fails: fix the cause, and after three identical failures stop and report the blocker. It does not see edits made through shell commands; run `ai-verify` yourself after those. Details: the evidence rule.

## Cost

The model is pinned to opusplan, so every plan-mode toggle switches model and throws the prompt cache away. Plan once per task, and skip plan mode for small changes.

## Code style

Marco's TypeScript and React invariants load on their own when you touch a `.ts` or `.tsx` file (the `typescript-invariants` rule in `~/.claude/rules/`). The full style rules are in `~/.claude/guidance/`; the `marco-code-style` skill has the depth. Project conventions always win.
