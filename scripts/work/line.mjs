/**
 * Production-line metrics: how the agent's pull requests fare once they are open.
 *
 * Reads the branches the agent created in this repo (branches.json), finds their
 * pull requests on every GitHub remote, and measures each one: commits pushed
 * after it opened, review-bot comments and what became of them, other people's
 * inline comments, time to merge, whether a later fix touched the same files
 * within the rework window, and the holdout score when the branch was judged. The user's own PRs from before the first agent
 * branch are the baseline. Trends only: nothing here passes or fails.
 *
 * @typedef {{ login: string, type: string }} IUser
 * @typedef {{ id: number, user: IUser, created_at: string, line: number | null, in_reply_to_id?: number, body?: string, path?: string, html_url?: string, subject_type?: string }} IReviewComment
 * @typedef {{ number: number, title: string, url: string, headRefName: string, createdAt: string, mergedAt: string | null, state: string, files: { path: string }[], commits: { committedDate: string }[] }} IPullRequest
 * @typedef {{ commitsAfterOpen: number, bot: { total: number, accepted: number, pushedBack: number }, humanInline: number, openToMergeDays: number | null }} IMeasures
 * @typedef {{ repo: string, pr: number, url: string | null, bot: string, path: string | null, at: string, body: string, reply: string | null, outcome: 'accepted' | 'pushed-back' | 'unanswered' }} IBotCommentRecord
 * @typedef {IMeasures & { repo: string, number: number, url: string, branch: string, state: string, createdAt: string, followUp: number | null, holdout: ReturnType<typeof holdoutScore> }} ILineRow
 */

import { spawnSync } from 'node:child_process';
import { git, normalizeRemote, repoKey } from '../lib/repo.mjs';
import { readJson } from '../lib/state.mjs';
import { holdoutScore } from '../holdout/store.mjs';

/** LinearB's rework window: a change to code younger than this is rework, not refactoring. */
export const FOLLOW_UP_WINDOW_DAYS = 25;
const DAY_MS = 86_400_000;
const GH_TIMEOUT_MS = 120_000;
const GH_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const PR_LIST_LIMIT = 200;
const REVERT_LIST_LIMIT = 100;
const BASELINE_SIZE = 40;
/** A reply that takes the finding: it agrees, or points at the commit that fixed it. */
const AGREEING_REPLY = /^\s*(good catch|agreed|fair|fixed|done|addressed|nice catch)\b|\bfixed in\b/i;
/** Listed for every PR. Files and commits are fetched per PR: in a list query they exceed GitHub's GraphQL node limit. */
const PR_FIELDS = 'number,title,url,headRefName,createdAt,mergedAt,state';

/**
 * @param {IUser} user
 * @param {string} self
 * @returns {'self' | 'bot' | 'human'}
 */
export function authorKind(user, self) {
  if (user.login === self) {
    return 'self';
  }
  return user.type === 'Bot' || user.login.endsWith('[bot]') ? 'bot' : 'human';
}

/**
 * A bot comment counts as accepted when the code under it changed afterwards
 * (GitHub sets its `line` to null: the comment is outdated), and as pushed back
 * when the code stayed and the user replied in its thread. A first reply that
 * agrees or names the fix ("Good catch", "Fixed in <sha>") is accepted too: the
 * fix often lands outside the commented lines, so the comment never goes
 * outdated. Anything else was left unanswered. `position` is no signal: GitHub
 * reports it as 1 throughout.
 * Only a thread's first comment counts: a bot's reply in a thread is not a new
 * finding. File-level comments have no line at all, so their outcome is unknown
 * and they are left out.
 *
 * @param {IReviewComment[]} reviewComments
 * @param {string} self
 * @returns {{ comment: IReviewComment, reply: string | null, outcome: 'accepted' | 'pushed-back' | 'unanswered' }[]}
 */
function botOutcomes(reviewComments, self) {
  // The first reply carries the verdict; later ones in the thread are follow-up talk.
  const replies = new Map(
    reviewComments
      .filter((comment) => authorKind(comment.user, self) === 'self' && comment.in_reply_to_id != null)
      .toReversed()
      .map((comment) => [comment.in_reply_to_id, comment.body ?? '']),
  );
  return reviewComments
    .filter((comment) => authorKind(comment.user, self) === 'bot' && comment.in_reply_to_id == null && comment.subject_type !== 'file')
    .map((comment) => {
      const reply = replies.get(comment.id) ?? null;
      const outcome = comment.line === null || (reply !== null && AGREEING_REPLY.test(reply)) ? 'accepted' : reply === null ? 'unanswered' : 'pushed-back';
      return { comment, reply, outcome };
    });
}

/**
 * @param {{ pr: Pick<IPullRequest, 'createdAt' | 'mergedAt' | 'commits'>, reviewComments: IReviewComment[], self: string }} input
 * @returns {IMeasures}
 */
export function measurePr({ pr, reviewComments, self }) {
  const opened = Date.parse(pr.createdAt);
  const outcomes = botOutcomes(reviewComments, self).map((entry) => entry.outcome);
  return {
    commitsAfterOpen: pr.commits.filter((commit) => Date.parse(commit.committedDate) > opened).length,
    bot: {
      total: outcomes.length,
      accepted: outcomes.filter((outcome) => outcome === 'accepted').length,
      pushedBack: outcomes.filter((outcome) => outcome === 'pushed-back').length,
    },
    humanInline: reviewComments.filter((comment) => authorKind(comment.user, self) === 'human').length,
    openToMergeDays: pr.mergedAt === null ? null : Math.round(((Date.parse(pr.mergedAt) - opened) / DAY_MS) * 10) / 10,
  };
}

/**
 * @param {Pick<IPullRequest, 'number' | 'title' | 'mergedAt' | 'files'> & { repo?: string }} merged
 * @param {(Pick<IPullRequest, 'number' | 'title' | 'mergedAt' | 'files'> & { repo?: string })[]} later Candidate PRs from any repo, in any order.
 * @returns {number | null} The first PR merged within the window that reverts this one, or fixes something in one of its files.
 *   File overlap alone is not rework: stacked work touches the same files on purpose.
 */
export function findFollowUp(merged, later) {
  if (merged.mergedAt === null) {
    return null;
  }
  const start = Date.parse(merged.mergedAt);
  const files = new Set(merged.files.map((file) => file.path));
  // GitHub titles a revert `Revert "<title>"`; a bare `#100` must not match `#1001`.
  const namesNumber = new RegExp(`#${merged.number}(?!\\d)`);
  const isRevert = (title) => /^revert\b/i.test(title) && (namesNumber.test(title) || title.includes(`"${merged.title}"`));
  const hit = later
    .filter((pr) => pr.repo === merged.repo && pr.number !== merged.number && pr.mergedAt !== null)
    .filter((pr) => {
      const elapsed = Date.parse(pr.mergedAt) - start;
      return elapsed > 0 && elapsed <= FOLLOW_UP_WINDOW_DAYS * DAY_MS;
    })
    .filter((pr) => isRevert(pr.title) || (/\bfix/i.test(pr.title) && pr.files.some((file) => files.has(file.path))))
    .sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt))[0];
  return hit?.number ?? null;
}

/**
 * One line per review-bot comment, for the memory-distill skill to group into
 * recurring classes, with the same outcome `measurePr` counts.
 *
 * @param {{ repo: string, number: number, reviewComments: IReviewComment[], self: string }} input
 * @returns {IBotCommentRecord[]}
 */
export function botCommentRecords({ repo, number, reviewComments, self }) {
  return botOutcomes(reviewComments, self).map(({ comment, reply, outcome }) => ({
    repo,
    pr: number,
    url: comment.html_url ?? null,
    bot: comment.user.login,
    path: comment.path ?? null,
    at: comment.created_at,
    body: comment.body ?? '',
    reply,
    outcome,
  }));
}

/**
 * @param {(number | null)[]} values
 * @returns {number | null}
 */
function median(values) {
  const present = values.filter((value) => value !== null).sort((a, b) => a - b);
  return present.length === 0 ? null : present[Math.floor(present.length / 2)];
}

/**
 * @param {string} iso
 * @returns {string} The Monday (UTC) of the week the date falls in.
 */
function weekOf(iso) {
  const date = new Date(iso);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/**
 * @param {string[]} args
 * @returns {{ ok: true, stdout: string } | { ok: false, error: string }}
 */
function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER_BYTES });
  if (result.status === 0) {
    return { ok: true, stdout: result.stdout };
  }
  return { ok: false, error: `gh ${args.slice(0, 3).join(' ')}: ${(result.stderr || result.error?.message || 'failed').trim().split('\n')[0]}` };
}

/**
 * @param {string} root
 * @returns {string[]} `owner/repo` for every GitHub remote, so a fork's PRs to upstream are found too.
 */
function githubRepos(root) {
  const remotes = (git(root, ['remote']) ?? '').split('\n').filter(Boolean);
  const repos = remotes
    .map((remote) => normalizeRemote(git(root, ['remote', 'get-url', remote]) ?? ''))
    .filter((key) => key !== null && key.startsWith('github.com/'))
    .map((key) => key.slice('github.com/'.length));
  return [...new Set(repos)];
}

/**
 * @param {string} repo
 * @param {number} number
 * @returns {{ ok: true, comments: IReviewComment[] } | { ok: false, error: string }}
 */
export function fetchReviewComments(repo, number) {
  const result = gh(['api', `repos/${repo}/pulls/${number}/comments`, '--paginate', '--jq', '.[]']);
  if (!result.ok) {
    return result;
  }
  return { ok: true, comments: result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
}

/**
 * @param {string} root
 * @returns {{ repos: string[], agent: (IPullRequest & { repo: string })[], baseline: (IPullRequest & { repo: string })[], all: IPullRequest[], cutoff: string | null, errors: string[] }}
 */
export function collectPrs(root) {
  const registry = readJson('branches.json', {})[repoKey(root)] ?? {};
  const created = Object.values(registry).map((entry) => entry.createdAt).sort();
  const cutoff = created[0] ?? null;
  const repos = githubRepos(root);
  /** @type {string[]} */
  const errors = [];
  /** @type {(IPullRequest & { repo: string })[]} */
  const mine = [];
  /** @type {IPullRequest[]} */
  const reverts = [];
  // Sequential on purpose: two gh calls per repo, and a repo or two per checkout.
  for (const repo of repos) {
    const listed = gh(['pr', 'list', '-R', repo, '--author', '@me', '--state', 'all', '--limit', String(PR_LIST_LIMIT), '--json', PR_FIELDS]);
    if (listed.ok) {
      mine.push(...JSON.parse(listed.stdout).map((pr) => ({ ...pr, repo })));
    } else {
      errors.push(listed.error);
    }
    const reverted = gh(['pr', 'list', '-R', repo, '--state', 'merged', '--search', 'Revert in:title', '--limit', String(REVERT_LIST_LIMIT), '--json', 'number,title,mergedAt']);
    if (reverted.ok) {
      reverts.push(...JSON.parse(reverted.stdout).map((pr) => ({ ...pr, repo, files: [] })));
    } else {
      errors.push(reverted.error);
    }
  }
  const agent = mine.filter((pr) => registry[pr.headRefName] !== undefined);
  const baseline = cutoff === null
    ? []
    : mine
        .filter((pr) => registry[pr.headRefName] === undefined && pr.createdAt < cutoff)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, BASELINE_SIZE);
  // Follow-ups can come from any of the user's PRs merged after a measured one, so those need their files too.
  const earliest = [...agent, ...baseline].map((pr) => pr.createdAt).sort()[0];
  const needDetail = earliest === undefined ? [] : mine.filter((pr) => pr.createdAt >= earliest);
  // One gh call per PR, sequential for now; running them in parallel is a noted follow-up.
  for (const pr of needDetail) {
    const detail = gh(['pr', 'view', String(pr.number), '-R', pr.repo, '--json', 'files,commits']);
    if (detail.ok) {
      Object.assign(pr, JSON.parse(detail.stdout));
    } else {
      errors.push(detail.error);
    }
  }
  for (const pr of mine) {
    pr.files ??= [];
    pr.commits ??= [];
  }
  return { repos, agent, baseline, all: [...mine, ...reverts], cutoff, errors };
}

/**
 * @param {{ root: string, self: string }} options
 * @returns {{ repos: string[], baselineBefore: string | null, summary: { agent: ReturnType<typeof summarise>, baseline: ReturnType<typeof summarise> }, trend: ReturnType<typeof trend>, agent: ILineRow[], botComments: IBotCommentRecord[], errors: string[] }}
 */
export function lineReport({ root, self }) {
  const { repos, agent, baseline, all, cutoff, errors } = collectPrs(root);
  /** @type {IBotCommentRecord[]} */
  const botComments = [];
  const measure = (pr, isAgent) => {
    const fetched = fetchReviewComments(pr.repo, pr.number);
    if (!fetched.ok) {
      errors.push(fetched.error);
    }
    if (fetched.ok && isAgent) {
      botComments.push(...botCommentRecords({ repo: pr.repo, number: pr.number, reviewComments: fetched.comments, self }));
    }
    return {
      repo: pr.repo,
      number: pr.number,
      url: pr.url,
      branch: pr.headRefName,
      state: pr.state,
      createdAt: pr.createdAt,
      ...measurePr({ pr, reviewComments: fetched.ok ? fetched.comments : [], self }),
      followUp: findFollowUp(pr, all),
      holdout: holdoutScore(root, pr.headRefName),
    };
  };
  const agentRows = agent.map((pr) => measure(pr, true));
  const baselineRows = baseline.map((pr) => measure(pr, false));
  return {
    repos,
    baselineBefore: cutoff,
    summary: { agent: summarise(agentRows), baseline: summarise(baselineRows) },
    trend: trend(agentRows),
    agent: agentRows,
    botComments,
    errors,
  };
}

/** @param {(IMeasures & { state: string, followUp: number | null })[]} rows */
function summarise(rows) {
  return {
    prs: rows.length,
    merged: rows.filter((row) => row.state === 'MERGED').length,
    medianCommitsAfterOpen: median(rows.map((row) => row.commitsAfterOpen)),
    medianBotComments: median(rows.map((row) => row.bot.total)),
    medianHumanInline: median(rows.map((row) => row.humanInline)),
    medianOpenToMergeDays: median(rows.map((row) => row.openToMergeDays)),
    followUps: rows.filter((row) => row.followUp !== null).length,
  };
}

/** @param {(IMeasures & { createdAt: string })[]} rows */
function trend(rows) {
  const weeks = Map.groupBy(rows, (row) => weekOf(row.createdAt));
  return [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week, group]) => ({
      week,
      prs: group.length,
      medianCommitsAfterOpen: median(group.map((row) => row.commitsAfterOpen)),
      medianBotComments: median(group.map((row) => row.bot.total)),
    }));
}

/**
 * @param {ReturnType<typeof lineReport>} report
 * @returns {string}
 */
export function formatReport(report) {
  const show = (value) => (value === null ? '-' : String(value));
  const lines = [`Repos: ${report.repos.join(', ') || 'no GitHub remote'}`];
  if (report.baselineBefore === null) {
    lines.push('No agent branches recorded for this repo.');
  } else if (report.summary.agent.prs === 0 && report.errors.length === 0) {
    lines.push('Agent branches are recorded, but none has a PR of yours yet.');
  }
  const row = (label, summary) =>
    `${label.padEnd(10)} ${String(summary.prs).padStart(4)} ${String(summary.merged).padStart(7)} ${show(summary.medianCommitsAfterOpen).padStart(13)} ${show(summary.medianBotComments).padStart(9)} ${show(summary.medianHumanInline).padStart(11)} ${show(summary.medianOpenToMergeDays).padStart(10)} ${String(summary.followUps).padStart(10)}`;
  lines.push('', `${'medians'.padEnd(10)} ${'PRs'.padStart(4)} ${'merged'.padStart(7)} ${'commits>open'.padStart(13)} ${'bot cmts'.padStart(9)} ${'human cmts'.padStart(11)} ${'days>merge'.padStart(10)} ${'follow-ups'.padStart(10)}`);
  lines.push(row('agent', report.summary.agent));
  lines.push(report.summary.baseline.prs === 0 ? 'baseline   none: no PRs of yours before the first agent branch' : row(`baseline*`, report.summary.baseline));
  if (report.baselineBefore !== null) {
    lines.push(`* your last ${BASELINE_SIZE} PRs or fewer opened before ${report.baselineBefore.slice(0, 10)}`);
  }
  if (report.trend.length > 0) {
    lines.push('', 'week        PRs  commits>open  bot cmts');
    for (const week of report.trend) {
      lines.push(`${week.week}  ${String(week.prs).padStart(4)}  ${show(week.medianCommitsAfterOpen).padStart(12)}  ${show(week.medianBotComments).padStart(8)}`);
    }
  }
  if (report.agent.length > 0) {
    lines.push('', 'PR          state   commits>open  bot (acc/back)  human  days  follow-up  holdout');
    for (const pr of report.agent) {
      lines.push(`#${String(pr.number).padEnd(10)} ${pr.state.slice(0, 6).padEnd(7)} ${String(pr.commitsAfterOpen).padStart(12)}  ${`${pr.bot.total} (${pr.bot.accepted}/${pr.bot.pushedBack})`.padStart(14)}  ${String(pr.humanInline).padStart(5)}  ${show(pr.openToMergeDays).padStart(4)}  ${(pr.followUp === null ? '-' : `#${pr.followUp}`).padEnd(9)}  ${pr.holdout === null ? '-' : `${pr.holdout.passed}/${pr.holdout.total} ${pr.holdout.mode}`}`);
    }
  }
  if (report.errors.length > 0) {
    lines.push('', `Incomplete: ${report.errors.length} gh call(s) failed`, ...report.errors.map((error) => `  ${error}`));
  }
  return `${lines.join('\n')}\n`;
}
