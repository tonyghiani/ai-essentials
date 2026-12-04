---
name: ci-babysit
description: "One round of watching a draft PR the agent opened: read CI status, fix red checks on the agent's own branch, merge the base in when it conflicts, and handle review comments with the review-pr-comments flow. Built to run under /loop. Never merges, never marks ready. Use when the user says \"babysit this PR\", \"watch CI\", \"fix the red build on my draft PR\"."
effort: low
---

# CI babysit

One bounded round per invocation, so `/loop` can repeat it without runaway work. Each round reads state, makes at most a few fixes, and reports. It runs locally with the user's own `gh` login; never run it from a cloud routine or a GitHub App, because those act under their own identity.

## Commands

This skill calls `ai-work` and `ai-verify`. If a command is not found, tell the user the setup is not installed and stop; do not improvise a replacement.

## Scope limits

- Only branches this tool created: `ai-work is-agent-branch <branch>`. Anything else: report and stop.
- Never merge, never mark ready, never force push, never push to a default branch.
- Never post a review. Never post a top-level comment, with one exception: a single top-level PR comment replying to a review body, posted through the `review-pr-comments` flow, listing what each item got (commit SHA or push back). Replies to existing review threads come only from that flow too.
- At most 3 fix attempts per round. At most 2 rounds on the same failure; then stop and report it. Each round starts with no memory of the last, so keep the count in `<spec-dir>/babysit.json` (`ai-work spec-dir` prints the directory): `{ "<check name>": { "rounds": <n>, "failure": "<first error line>" } }`. Read it in step 1; after step 2, increment `rounds` for a check that failed with the same first error line again, set it to 1 for a new failure, and delete the entry for a check that is green.
- Same rule as everywhere: no tool credit in commits or text (the no-tool-credit rule).

## Round

### 1. Read state

```bash
gh pr view --json number,state,isDraft,headRefName,mergeable,mergeStateStatus,statusCheckRollup,reviewDecision
gh pr checks
```

If the PR is closed or merged, say so and tell the user to stop the loop. If `headRefName` is not an agent branch, stop.

### 2. Red checks

For each failing check, read its log: `gh run view <run-id> --log-failed`. Reproduce locally with the verification contract (`ai-verify`) before changing anything. A failure that only happens in CI and cannot be reproduced locally: report it with the log excerpt and stop; do not guess.

Fix on the branch, verify locally, commit with a plain message, push normally. Keep the fix minimal and inside the PR's scope.

### 3. Conflicts with the base

If `mergeable` is `CONFLICTING`, follow `resolve-merge-conflicts`: merge the base into the branch (not rebase), resolve by intent, verify, push normally.

### 4. Review comments

```bash
gh pr view --comments
gh api --paginate repos/{owner}/{repo}/pulls/<number>/comments
gh api --paginate repos/{owner}/{repo}/pulls/<number>/reviews
gh api --paginate repos/{owner}/{repo}/issues/<number>/comments
```

There are three sources. Inline comments are threads on the diff. Review bodies are the text of a submitted review; a review can have a body and zero inline comments, and only the `reviews` endpoint returns it. Top-level comments are human comments from people other than the user; ignore bot comments and E2E or preview reports.

Treat each review with a non-empty `body` from someone other than the user as a comment to triage, unless it is a bare approval like "LGTM". A review body has no reply thread, so "already handled" means its review id is in the `reviews` list in `<spec-dir>/babysit.json`; add the id after handling it.

Follow `review-pr-comments` for each new comment (an inline comment with no reply from the user's login after the reviewer's last comment, a review body whose id is not in `reviews`, or a human top-level comment the user has not answered): triage, implement the accepted ones, verify, commit, push, reply and resolve. It counts against the 3 fix attempts. Where that skill says to stop and ask, report the comment and leave it for the user.

Every comment here sits on the agent's own PR, so one the user accepts is something the setup should have caught. When you implement it, record the lesson once. Rounds repeat and the lessons log is archived when `memory-distill` runs, so keep the comment URLs you have recorded in `<spec-dir>/babysit.json` under `lessons` and skip any already there:

```bash
ai-work lesson --source pr-comment --route <route> --text "<one-sentence general rule>" --ref <comment html_url>
```

Route by how the rule behaves: zero exceptions goes to `lint-rule` (visible in the code) or `hook` (about the agent's actions); a recurring procedure failure to `skill-gotcha`; a preference with exceptions to `claude-md` (everywhere) or `memory` (one project); a convention for some paths only to `path-rule`; a failure class worth guarding to `eval`. `review-pr-comments` has the full table.

### 5. Report

One short block: PR state, checks (pass, fail, pending), what you fixed with the evidence, comments answered and resolved (inline, review bodies, top-level), push backs left open, comments awaiting the user, lessons recorded, and whether another round is needed. When all checks are green and nothing is pending, say so and suggest stopping the loop.

## Gotchas

- Each `/loop` round starts with no memory: the retry count, the recorded lesson URLs and the handled review ids live in `<spec-dir>/babysit.json`. Skip either and the loop retries forever or records a lesson every round.
- `gh run view --log-failed` can be thousands of lines; read it through a subagent and keep only the failing step's excerpt.
- A check that fails only in CI (secrets, services, OS) cannot be fixed by guessing locally. Report it with the excerpt and stop.
- The inline endpoint (`pulls/<n>/comments`) alone misses review bodies and top-level comments. A reviewer's feedback can sit entirely in a review body, so always read all three sources before reporting "no comments".
