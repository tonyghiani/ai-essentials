---
name: review-pr
voice-profile: marco
description: Review a GitHub pull request by URL using the review-team skill, run it locally when the change needs a manual check (API, server or client behaviour), and post the result on the PR as one review by the user: inline comments plus a general body with the readiness verdict, with screenshots or a recording of any failure inside that body. Request changes when anything blocks, comment otherwise. Never approves. Uses a personal voice profile by default; swap the voice profile in the shared folder for your own. Use when the user shares a PR URL, asks to review a PR, or mentions "review pr".
effort: medium
---

# Review PR

Fetch a GitHub PR, check out its branch, run the review-team skill, run the
change locally when reading the code cannot settle it, and post the result on
the PR as one review: inline conventional comments plus a general body about
readiness. The user stays in charge of approving. This skill never approves,
merges or marks anything ready.

Posting is part of the job. Invoking the skill is the user's go-ahead to post
the comments it writes, as the user, on the PR it was given. Nothing else is
published: no other PR, issue or channel.

## Path resolution

Paths below are relative to this skill's own directory, wherever the tool
installed it.

## Inputs

The user provides a GitHub PR URL (e.g. `https://github.com/org/repo/pull/123`).
Extract `OWNER/REPO` and `PR_NUMBER` from the URL.

## Workflow

### Step 1: Fetch PR and check out the branch

```bash
gh pr view $PR_NUMBER --repo $OWNER/$REPO --json title,body,baseRefName,headRefName,headRefOid,files,additions,deletions,author,state
```

If the PR has more than 50 changed files, warn the user and ask whether to
proceed or narrow the scope.

Check the PR out the way the user's `git co-pr <n>` alias does. The alias runs
`git fetch upstream pull/$1/head:pr/$1 && git checkout pr/$1`. That fetches the
PR's head ref, so it works for fork PRs too, and leaves a local branch `pr/N`.
Use the remote whose URL is `$OWNER/$REPO` (usually `upstream`; check
`git remote -v`):

```bash
git fetch <remote> +pull/$PR_NUMBER/head:pr/$PR_NUMBER
```

The `+` lets a second review of the same PR move the local `pr/N` branch to the
new head.

Then pick where the checkout goes:

- **Clean working tree, and no local run needed (Step 3):** `git checkout pr/$PR_NUMBER` in place.
- **Dirty working tree, or a local run is needed:** a worktree beside the repo,
  so the user's tree and any app already running there are untouched:
  `git worktree add ../<repo>-pr-$PR_NUMBER pr/$PR_NUMBER`. Work from that
  directory for the rest of the skill.

Note the previous branch (`git rev-parse --abbrev-ref HEAD`) so you can tell
the user how to return.

### Step 2: Run the review-team skill

Read and follow `../review-team/SKILL.md` using **branch review mode**.
The checked-out PR branch is the HEAD; the base branch from the PR metadata is
the comparison target.

The review-team skill handles gathering context, reading reviewer personas,
launching its two-reviewer panel (Adversarial and Conventions), and consolidating findings into a report.

### Step 3: Decide whether the change needs a local run, and run it

Read the diff and decide. No confirmation needed; the call is yours.

Run it when the change alters behaviour that only shows at runtime:

- a server route, request or response shape, validation, auth, or a saved object
  or storage change that an API caller would see
- client code a user would see or click: a page, flyout, form, hook that drives
  UI state, copy, navigation
- a change whose PR body or test plan describes steps to try by hand

Skip it when reading is enough: refactors that keep behaviour, types only,
tests only, docs, comments, build or CI config, generated files, dependency
bumps with no code change. Say nothing about it in the review; whether and how
you ran the change is not the author's concern.

When you run it, use the worktree from Step 1 and follow
`../verify-app/SKILL.md` with these differences:

- Steps to try come from the PR body, its test plan and the diff. Mark in your
  notes which steps the PR named and which you inferred; a green run of
  inferred steps does not prove the PR's own claim.
- An instance already running, from this repo or any other checkout, never
  blocks the run and is never a reason to skip it. Start the PR's app from the
  worktree in a new local environment: `ai-verify --app-start --force-new --port <free port>`.
  Never stop an instance you did not start.
- A change that touches both server and client gets both surfaces exercised.
- Save screenshots and the recording with `ai-proof dir`, under names that say
  what failed (`failure-save-button-disabled.png`, `failure-walkthrough.webm`).
  Record every multi-step UI walkthrough when the tool can, but keep the file
  only if it shows a failure; delete the passing ones.
- If the app cannot start after the one attempt verify-app allows, or the
  contract has no `app` block, do not guess, and do not explain the gap in the
  review. Tell the user in your reply (Step 6) and leave it out of the posted text.
- Clean up when done: `ai-verify --app-stop` for what you started, and leave the
  worktree in place until Step 6 so the user can inspect it.

A failed check is a finding. Treat it as Critical when the PR's own claimed
behaviour fails, Important when an adjacent flow breaks, and attach its
evidence to the comment it produces in Step 4.

Nothing in the posted review mentions that a run was skipped, could not start,
or why. The branching in this skill is for the user's machine; the author reads
findings, not process.

### Step 4: Turn the report into conventional comments

Take the Review Team Report and the verification findings and convert each into
a comment.

Every comment keeps the `file:line` (or `file:start-end`) from its report
entry. A comment without one is not finished: read the file at the checked-out
head and find the line before writing it up. The line must be a line of the
PR's new file that appears in the diff (`gh pr diff $PR_NUMBER --repo $OWNER/$REPO`).
When the finding is about code the diff does not show, give the nearest changed
line in the same file and say `(not in the diff, line N)`. A finding with no
file at all (a runtime failure with no single culprit line) goes into the
review body in Step 5, not inline.

#### Severity → conventional comment label mapping

| Report severity | Conventional label              |
|-----------------|---------------------------------|
| Critical        | `issue (blocking):`             |
| Important       | `suggestion:`                   |
| Minor           | `nitpick (non-blocking):`       |

Never write `praise:` comments.

Use other labels when they fit better:
- `question:` when the finding is uncertain
- `thought (non-blocking):` for ideas worth considering
- `todo:` for small mechanical fixes
- `polish (non-blocking):` for quality-of-life improvements

#### Voice

Read and follow `../shared/pr-review-voice-marco.md` for tone and phrasing.
Replace with your own voice profile file if this repo is forked.

These comments go out under the user's name. Write them as the user would, in
first person, with no mention of tools, agents, models or the skill, and no
attribution line of any kind.

#### Code snippets

Where there's a clear improvement, include a plain code snippet showing how
you'd write it. These aren't GitHub suggestion blocks; they're illustrative
snippets the author can adapt, since the same pattern may apply in multiple
places. Keep them short (1-10 lines).

### Step 5: Post on the PR

#### 5a. Skip what is already there

On a re-review, comments from an earlier pass may exist. Read them first:

```bash
gh api repos/$OWNER/$REPO/pulls/$PR_NUMBER/comments --paginate
```

Drop any new comment whose path and line already carry a comment by the
signed-in user (`gh api user --jq .login`) on the same point.

#### 5b. One review: inline comments plus the general body

The general comment is the `body` of the same review that carries the inline
comments. Never post it as a separate PR comment, and never post a second
review for the same pass. When a check failed, do 5d first: its uploaded URLs
go into this body.

Write the review JSON to a file in the scratchpad (never in the repo) and post
it in a single call, so the author gets one notification:

```json
{
  "commit_id": "<headRefOid from Step 1>",
  "event": "COMMENT",
  "body": "<general body, see 5c>",
  "comments": [
    { "path": "src/a.ts", "line": 42, "side": "RIGHT", "body": "suggestion: ..." },
    { "path": "src/b.ts", "start_line": 15, "line": 20, "side": "RIGHT", "body": "..." }
  ]
}
```

```bash
gh api repos/$OWNER/$REPO/pulls/$PR_NUMBER/reviews -X POST --input <file>
```

`event` is `REQUEST_CHANGES` when there is any Critical finding (any
`issue (blocking):` comment) or a failed run, and `COMMENT` otherwise. Never
`APPROVE`, whatever the findings; approving is the user's and the guard blocks
it. On the user's own PR GitHub rejects `REQUEST_CHANGES` with a 422: post it as
`COMMENT` and keep the readiness sentence.

If GitHub rejects a line with a 422, the line is not in the diff. Move that
comment into the body as a `path:line` bullet instead of retrying with a
guessed line. With no inline comments, `comments` is an empty array and the
body still goes out.

#### 5c. The general body: readiness, plus failures

It carries, in this order:

1. **Readiness**, one plain sentence, one of:
   - `Nothing blocking from my side.` when there are no Critical or Important findings and the run, if any, passed.
   - `A few things to fix before this can go in, listed inline.` when there are Important findings and no Critical ones.
   - `Not ready yet: <the blocking thing in one line>.` when there is any Critical finding or a failed run.
2. **What was checked**, one or two short lines naming the perspectives that
   reviewed (e.g. correctness, conventions) and, when you ran the change, what
   was exercised. Never say that something was not run, or why.
3. **Failures**, only when there are any: for each, the steps to reproduce,
   what happened against what the PR claims, and the screenshot or recording
   (uploaded as in 5d).
4. **Comments that could not go inline**, as `path:line` bullets.

#### 5d. Failure media goes in the review body

Failure screenshots and recordings are always attached. `gh api` and
`gh pr review` cannot upload files; only `gh pr comment --attach` can (gh
2.99.0 or later). So borrow its uploader, before posting the review:

1. Write the failures section to a scratchpad file, with a reference per file
   (`![Save stays disabled](failure-save-button-disabled.png)`; a video is a
   bare reference line). Keep the file beside the media or use paths relative
   to it.
2. Post it as a throwaway comment:
   `gh pr comment $PR_NUMBER --repo $OWNER/$REPO --body-file <file> --attach "<proof dir>/failure-save-button-disabled.png#Save stays disabled after editing" --attach "<proof dir>/failure-walkthrough.webm"`
3. Read the comment back (`gh pr view $PR_NUMBER --repo $OWNER/$REPO --json comments`,
   the last one by the signed-in user). Its body now holds the uploaded asset
   URLs. Copy the rewritten failures section into the review body in place of
   your local references.
4. Delete the throwaway comment (`gh api -X DELETE repos/$OWNER/$REPO/issues/comments/<id>`),
   then post the review from 5b.

If the installed gh is older, or any step fails, do not drop the media. Keep
the throwaway comment, post the review, and tell the user in Step 6 that the
media sits in a separate comment and why. Do not claim the review carries media
it does not.

This does the upload once per pass, and only when a check failed. Passing runs
leave no media.

### Step 6: Report to the user

Reply with, not as a PR comment:

- The link to the posted review, and which event it went out as.
- `**Summary**: X inline comments (Y blocking, Z suggestions, W nitpicks)`, and
  the readiness sentence you posted.
- Anything not posted and why (duplicates skipped, lines moved into the body,
  failure media left in a separate comment).
- Whether the change was run locally, and if a run was needed and could not
  happen, the reason. This is for the user only, never in the posted review.
- How to go back: `git checkout <previous branch>`, and
  `git worktree remove ../<repo>-pr-$PR_NUMBER` if you made a worktree.
- A reminder that approving is still theirs.

## Edge cases

- **PR too large (> 50 files):** ask the user to confirm or narrow scope.
- **Auth failure:** tell the user to run `gh auth login`.
- **PR already merged or closed:** still review and post; the user may want the
  feedback on record. Skip any local run, since the code is on the base branch.
- **Dirty working tree:** use a worktree; never switch branches under the user's changes.
- **No remote matches `$OWNER/$REPO`:** fall back to
  `gh pr checkout $PR_NUMBER --repo $OWNER/$REPO --detach` inside a worktree.
- **Your own PR:** review and post as normal; GitHub allows a comment review on it, not request changes.
- **Nothing to say:** when there are no findings at all, post the review with an
  empty `comments` array and the readiness body.
