---
name: open-draft-pr
description: Pushes the agent's own branch and opens a draft pull request attributed to the user alone, after auditing commits and body for tool credit and confirming checks pass. Never marks a PR ready and never merges. Use at the end of a delivery, or when the user says "open a draft PR", "push this as a draft".
effort: low
allowed-tools: Bash(git status *) Bash(git log *) Bash(git diff *) Bash(ai-work *) Bash(ai-verify *) Bash(ai-proof *) Bash(gh label list *) Bash(gh pr list *)
---

# Open draft PR

The last step of a delivery. It does one thing: put the finished branch on the remote as a draft PR under the user's name. Everything else (describing, reviewing, deciding what leaves draft) is somebody else's job.

## Commands

This skill calls `ai-work`, `ai-verify`, `ai-proof`, `ai-pr-body` and `ai-audit`. If a command is not found, tell the user the setup is not installed and stop; do not improvise a replacement.

## Where you start

Gathered when this skill started (in a tool that does not run these, run them yourself):

```!
git status --short --branch || true
git log --oneline -10
ai-work is-agent-branch && echo "agent branch: yes" || echo "agent branch: no"
ai-work task list || true
```

## Hard limits

- Draft only: `gh pr create --draft`. Never `gh pr ready`, never `gh pr merge`; a hook blocks both.
- Only a branch recorded as yours: `ai-work is-agent-branch`. If it is not, stop and ask.
- Never force push, never push to a default branch.
- No tool credit anywhere: not in commits, the title, the body, or a comment. The user's own `gh` login and git identity are the only identities.

## Steps

### 1. Preconditions

- Working tree is clean and everything is committed.
- The verification contract passes: `ai-verify`. Show the output.
- The proof is staged. Screenshots, recordings and reports saved while verifying sit in the folder `ai-proof dir` prints. Run:

  ```bash
  ai-proof attach
  ```

  It writes `proof.md` in the spec directory (which `ai-pr-body` puts in the PR under `## ✅ Proof of done`) and prints the `--attach '<file>#<alt>'` flags for `gh`. Images and video are uploaded by `gh` when it creates or edits the PR; a short text report is inlined as a code block. Keep the printed flags for step 5. A change to UI files needs a screenshot or recording here; `ai-pr-body` refuses without one or a `No screenshot or recording: <reason>` line. An empty folder is fine when the change has nothing to show: the flags are empty, and the body carries the command evidence alone, or one sentence on why no proof applies.

  If `ai-proof attach` says the `gh` is too old (`--attach` needs 2.99.0), tell the user to upgrade it, and until then run `ai-proof publish` instead: it pushes the files to the `ai-proof` branch of the remote (never forced) and writes linked markdown to `proof.md`. Do not push proof files to the work branch.
- The PR body is built, not just written. Write the description with `pr-description-template` to `pr-description.md` in the spec directory (`ai-work spec-dir`), then build the body:

  ```bash
  ai-pr-body
  ```

  When the description has no `## ✅ Proof of done` section, it builds one from the passed ledger tasks and `proof.md`. It refuses a description that drifted from the template (no `## 📓 Summary` heading, anything above it, no proof of done, or a proof section that says nothing) and writes `pr-body.md`. Never open the PR from a body that did not pass: the guard refuses it from an agent branch whose body lacks the summary or proof heading. `## ✅ Proof of done` is required; `## 📸 Screenshots` and `## 🧪 Testing` are optional. Add no other section.

### 2. Audit

```bash
ai-pr-body --check "$(ai-work spec-dir)/pr-body.md"
```

It must print `ok`. Then audit commits and body for tool credit:

```bash
ai-audit --body-file "$(ai-work spec-dir)/pr-body.md"
```

It must print `clean`. On a problem, do not push. Fix the PR body yourself. For a commit problem, tell the user which commit and why; rewriting commits is theirs to approve, even unpushed ones.

### 3. Push

```bash
git push -u origin <branch>
```

Use the remote the branch tracks if it has one, or `remote.pushDefault`. A rejected push means the remote moved or you lack access: report it. Do not retry with force.

### 4. Pick labels

Choose labels from what this repo already uses for similar changes in the same code area. Do not invent a label.

```bash
git diff --name-only <base>...HEAD
gh label list --limit 200
gh pr list --state merged --limit 30 --json number,title,labels,files
```

Find the merged PRs whose files overlap the paths this branch touches (same plugin or package directory first, then the parent area) and note which labels they carry. Keep a label when most of those PRs have it and it fits this change: the team or area label, the change type (bug, feature, refactor), a release-note label if the repo uses one. Drop a label that only appears on a PR that was unusual. Use only names that `gh label list` returned, spelled exactly.

When no similar PR carries a label, or the repo has none, open the PR without labels and say so in the report. Do not guess.

### 5. Open the draft

A resumed or retried run may have opened the PR before it stopped. Check first:

```bash
gh pr view <branch> --json url,isDraft,state
```

If an open PR exists for this branch, do not create another: refresh its body with `ai-proof apply <pr>`, which saves the live body, rebuilds the description with the proof, uploads the files and checks the result (add `--dry-run` to see the body first), add any missing labels with `--add-label`, and report its URL. If it is no longer a draft, the user marked it ready; leave it as it is and say so. Otherwise create it:

```bash
gh pr create --draft --title "<concise title>" --body-file "<spec-dir>/pr-body.md" --label "<label>" --label "<label>" <the --attach flags from step 1>
```

`gh` uploads each attached file and rewrites the matching path in the body to the uploaded asset, so the images show inline and a recording plays in the PR. Check the PR afterwards: `gh pr view <branch> --json body --jq .body` must contain `github.com/user-attachments/assets/` URLs and no local `/…/proof/` paths.

Add `--base <branch>` only when the repo's default base is not the intended one. The title is plain: what the change does, no prefix naming a tool.

### 6. Report

Print the PR URL, the proof files attached (or published, on the fallback) and the check that the body shows uploaded assets, the labels set and the similar PRs they came from, the audit result, and the verification evidence. Say that the PR is a draft and that marking it ready is the user's decision.

## If something is blocked

A guard hook may refuse a command and print a reason. Fix the text or the command so it complies; do not look for another route to the same outcome.

## Gotchas

- The guard reads command text. `gh pr create` without `--draft`, or `gh pr new`, is refused, and so is a body that lacks the template headings; pass the body built by `ai-pr-body` with `--body-file` rather than inline.
- Any shell command whose text mentions a PR command or a trailer-like line (`Co-authored-by: ...`), such as a heredoc writing notes, is refused even though it opens nothing. Write such files with the editor tools.
- `git push origin HEAD` while on a default branch is refused; push from the agent's branch by name.
- `gh --attach` needs push access to the repository you open the PR against, and uploads with your `gh auth login` token. Files over 10 MB (image) or 100 MB (video, 10 MB on a free plan) are refused by GitHub; `ai-proof attach` leaves oversize ones out and says so. GitHub Enterprise Server is not supported by it.
- `gh pr edit --attach` without a body flag appends to the existing description. With `--body-file` it replaces the description with the file, so pass `pr-body.md` and the flags together.
- A recording's reference must be alone in its paragraph to render as a player; `ai-proof attach` writes it that way. Do not move it into a sentence.
- `ai-proof publish` (the fallback) pushes to the remote the work branch tracks; set `AI_PROOF_REMOTE` or pass `--remote` to use a fork. Its images render inline through GitHub's `?raw=true` blob URL, and a recording shows as a link.
- `ai-audit` fails, not passes, when the base does not resolve. On a detached checkout pass the base commit explicitly.
