import { prisma } from "../db/client.js";
import { dashboardService, type BoardPullRequest, type BoardReviewer } from "../services/dashboard.service.js";
import { commitService } from "../services/commit.service.js";
import {
  describeLinkFailure,
  markAllPendingReviewed,
  markLinkReviewed,
  requestCommitReview,
  requestWholeReReview,
  type ActingReviewer,
} from "../services/commit-review.flow.js";
import { findBestMatch } from "../utils/fuzzy-match.js";
import { PR_STATE_LABELS, REVIEWER_STATE_LABELS, formatAge } from "../utils/review-state.js";

export interface ToolOutcome {
  text: string;
  isError?: boolean;
}

export interface PullRequestRef {
  repo?: string | undefined;
  number: number;
}

const MIN_HASH_PREFIX = 7;

function fail(text: string): ToolOutcome {
  return { text, isError: true };
}

async function actingUser(userId: string): Promise<ActingReviewer | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, displayName: true },
  });
  return user ? { userId: user.id, displayName: user.displayName } : null;
}

function prLabel(pr: { repositorySlug: string; bitbucketId: number }): string {
  return `${pr.repositorySlug}#${pr.bitbucketId}`;
}

function reviewerLine(reviewer: BoardReviewer): string {
  let line = `${reviewer.displayName}: ${REVIEWER_STATE_LABELS[reviewer.state]}`;
  if (reviewer.pendingCommitCount > 0) line += ` (${reviewer.pendingCommitCount} commit(s) to review)`;
  if (reviewer.newCommitCount > 0) line += ` (+${reviewer.newCommitCount} new since their review)`;
  return line;
}

function myReviewState(reviewer: BoardReviewer): string {
  if (reviewer.state === "AWAITING_RE_REVIEW") {
    const parts = ["Re-review requested from you"];
    if (reviewer.pendingCommitCount > 0) {
      parts.push(`${reviewer.pendingCommitCount} commit(s) to review`);
      if (reviewer.pendingCommitsLink) parts.push(`diff: ${reviewer.pendingCommitsLink}`);
    } else if (reviewer.manualReReviewPending) {
      parts.push("whole PR");
    }
    return parts.join(" — ");
  }
  if (reviewer.state === "AWAITING_FIRST_REVIEW") return "First review (you have not reviewed it yet)";
  return REVIEWER_STATE_LABELS[reviewer.state];
}

function prHeader(pr: BoardPullRequest): string {
  const stale = pr.stale ? ", STALE" : "";
  return `${prLabel(pr)} "${pr.title}" — by ${pr.authorName}, open ${formatAge(pr.ageMs)}${stale}`;
}

export async function myReviews(userId: string): Promise<ToolOutcome> {
  const board = await dashboardService.getPersonBoard(userId);
  if (!board) return fail("Your PR Tracker account no longer exists. Reconnect the MCP server.");

  if (board.toReview.length === 0) {
    return { text: `${board.displayName}, nothing is waiting for your review right now.` };
  }

  const lines = [`${board.toReview.length} pull request(s) waiting for ${board.displayName}'s review:`, ""];

  for (const pr of board.toReview) {
    const mine = pr.reviewers.find((reviewer) => reviewer.userId === userId);
    const others = pr.reviewers.filter((reviewer) => reviewer.userId !== userId);
    lines.push(`- ${prHeader(pr)}`);
    if (mine) lines.push(`  You: ${myReviewState(mine)}`);
    if (others.length > 0) lines.push(`  Other reviewers: ${others.map(reviewerLine).join("; ")}`);
    if (pr.url) lines.push(`  ${pr.url}`);
  }

  if (board.alreadyReviewed.length > 0) {
    lines.push("", `Already reviewed by you (nothing to do): ${board.alreadyReviewed.map(prLabel).join(", ")}`);
  }

  return { text: lines.join("\n") };
}

export async function myPullRequests(userId: string): Promise<ToolOutcome> {
  const board = await dashboardService.getPersonBoard(userId);
  if (!board) return fail("Your PR Tracker account no longer exists. Reconnect the MCP server.");

  if (board.authored.length === 0) {
    return { text: `${board.displayName} has no open (non-draft) pull requests.` };
  }

  const lines = [`${board.displayName}'s open pull requests (${board.authored.length}):`, ""];

  for (const pr of board.authored) {
    lines.push(`- ${prHeader(pr)}`);
    lines.push(`  Status: ${PR_STATE_LABELS[pr.state]}${pr.waitingOn.length > 0 ? ` — waiting on ${pr.waitingOn.join(", ")}` : ""}`);
    if (pr.reviewers.length > 0) lines.push(`  Reviewers: ${pr.reviewers.map(reviewerLine).join("; ")}`);
    if (pr.url) lines.push(`  ${pr.url}`);
  }

  return { text: lines.join("\n") };
}

type FoundPullRequest =
  | { ok: true; pr: { id: string; bitbucketId: number; repositorySlug: string; isDraft: boolean } }
  | { ok: false; outcome: ToolOutcome };

export async function findOpenPullRequest(ref: PullRequestRef): Promise<FoundPullRequest> {
  const repo = ref.repo?.trim().split("/").pop() ?? "";

  const candidates = await prisma.pullRequest.findMany({
    where: {
      provider: "GITHUB",
      state: "OPEN",
      bitbucketId: ref.number,
      ...(repo !== "" ? { repositorySlug: { equals: repo, mode: "insensitive" as const } } : {}),
    },
    select: { id: true, bitbucketId: true, repositorySlug: true, isDraft: true },
  });

  if (candidates.length === 0) {
    const where = repo !== "" ? ` in ${repo}` : "";
    return { ok: false, outcome: fail(`No open pull request #${ref.number}${where} in PR Tracker.`) };
  }

  if (candidates.length > 1) {
    return {
      ok: false,
      outcome: fail(
        `#${ref.number} is open in several repositories: ${candidates.map(prLabel).join(", ")}. Pass "repo" to pick one.`
      ),
    };
  }

  return { ok: true, pr: candidates[0]! };
}

export async function pullRequestStatus(ref: PullRequestRef): Promise<ToolOutcome> {
  const found = await findOpenPullRequest(ref);
  if (!found.ok) return found.outcome;

  const pr = await dashboardService.getPullRequest(found.pr.id);
  if (!pr) {
    return { text: `${prLabel(found.pr)} is a draft, so PR Tracker does not track its reviews yet.` };
  }

  const lines = [
    prHeader(pr),
    `Branch: ${pr.sourceBranch} → ${pr.destBranch}`,
    `Status: ${PR_STATE_LABELS[pr.state]}${pr.waitingOn.length > 0 ? ` — waiting on ${pr.waitingOn.join(", ")}` : ""}`,
    pr.reviewers.length > 0 ? `Reviewers: ${pr.reviewers.map(reviewerLine).join("; ")}` : "Reviewers: none",
  ];

  if (pr.url) lines.push(pr.url);

  if (pr.commits.length > 0) {
    lines.push("", "Commits (oldest first):");
    for (const commit of pr.commits) {
      lines.push(`- ${commit.shortHash} ${commit.summary} (${commit.authorName}, first seen ${commit.firstSeenAt.toISOString()})`);
    }
  }

  return { text: lines.join("\n") };
}

export async function markReviewed(userId: string, ref: PullRequestRef & { link?: string | undefined }): Promise<ToolOutcome> {
  const found = await findOpenPullRequest(ref);
  if (!found.ok) return found.outcome;

  const reviewer = await actingUser(userId);
  if (!reviewer) return fail("Your PR Tracker account no longer exists. Reconnect the MCP server.");

  const label = prLabel(found.pr);
  const link = ref.link?.trim();

  if (link) {
    const result = await markLinkReviewed(reviewer, link, found.pr.id);
    if (!result.ok) return fail(describeLinkFailure(result));
    return {
      text: `Marked ${result.reviewed} commit(s) on ${prLabel(result.pullRequest)} as reviewed; the author was notified on Slack. ${remainingText(result.remaining)}`,
    };
  }

  const result = await markAllPendingReviewed(found.pr.id, reviewer);

  if (!result.ok) {
    switch (result.reason) {
      case "NOT_FOUND":
        return fail(`${label} is no longer open.`);
      case "NOT_REVIEWER":
        return fail(`You are not a reviewer on ${label}.`);
      case "NOT_AWAITING_RE_REVIEW":
        return fail(
          `Nothing on ${label} is waiting for your re-review. A first review (approve / request changes) is done on GitHub, not in PR Tracker.`
        );
    }
  }

  if (result.reviewedCommits > 0) {
    return {
      text: `Marked ${result.reviewedCommits} commit(s) on ${label} as reviewed; the author was notified on Slack. ${remainingText(result.remaining)}`,
    };
  }

  return { text: `Marked the re-review of ${label} as done; the author was notified on Slack.` };
}

function remainingText(remaining: number): string {
  return remaining > 0 ? `${remaining} commit(s) still wait for your review.` : "Nothing left to review there.";
}

export async function requestReReview(
  userId: string,
  input: PullRequestRef & { fromCommit?: string | undefined; reviewers?: string[] | undefined }
): Promise<ToolOutcome> {
  const found = await findOpenPullRequest(input);
  if (!found.ok) return found.outcome;

  const requester = await actingUser(userId);
  if (!requester) return fail("Your PR Tracker account no longer exists. Reconnect the MCP server.");

  const label = prLabel(found.pr);

  const reviewerRows = await prisma.pRReviewer.findMany({
    where: { pullRequestId: found.pr.id },
    include: { user: { select: { id: true, displayName: true, githubLogin: true } } },
  });
  const prReviewers = reviewerRows.map((row) => row.user);

  if (prReviewers.length === 0) return fail(`${label} has no reviewers to ask.`);

  const resolved = resolveReviewers(input.reviewers, prReviewers);
  if (!resolved.ok) return resolved.outcome;

  const reviewerIds = resolved.users.map((user) => user.id);
  const names = resolved.users.map((user) => user.displayName).join(", ");
  const fromCommit = input.fromCommit?.trim();

  if (!fromCommit) {
    const result = await requestWholeReReview(found.pr.id, requester, reviewerIds);
    if (!result.ok) return fail(reReviewFailure(result.reason, label));
    return { text: `Requested a re-review of the whole ${label} from ${names}. They were notified on Slack.` };
  }

  if (!/^[0-9a-f]+$/i.test(fromCommit) || fromCommit.length < MIN_HASH_PREFIX) {
    return fail(`"from_commit" must be a commit hash (at least ${MIN_HASH_PREFIX} hex characters).`);
  }

  await commitService.syncCommitsSafely(found.pr.id);
  const commits = await commitService.activeCommits(found.pr.id);
  const matches = commits.filter((commit) => commit.hash.toLowerCase().startsWith(fromCommit.toLowerCase()));

  if (matches.length === 0) {
    return fail(
      `Commit ${fromCommit} is not in ${label}. Push it first; pull_request_status lists the commits PR Tracker knows about.`
    );
  }

  if (matches.length > 1) {
    return fail(`${fromCommit} matches several commits in ${label}; use a longer hash.`);
  }

  const result = await requestCommitReview(found.pr.id, requester, reviewerIds, matches[0]!.hash);
  if (!result.ok) {
    if (result.reason === "COMMIT_NOT_FOUND") {
      return fail(`Commit ${fromCommit} is not in ${label} anymore.`);
    }
    return fail(reReviewFailure(result.reason, label));
  }

  const commitList = result.commits.map((commit) => `- ${commit.hash.slice(0, 7)} ${commit.message.split("\n")[0]}`);

  return {
    text: [
      `Requested review of ${result.commits.length} commit(s) on ${label} from ${names}. They were notified on Slack.`,
      ...commitList,
      `Diff: ${result.link}`,
      "Commits pushed later are added to this request automatically until they mark it reviewed.",
    ].join("\n"),
  };
}

function reReviewFailure(reason: "NOT_FOUND" | "NOT_AUTHOR" | "NO_REVIEWERS_SELECTED", label: string): string {
  switch (reason) {
    case "NOT_FOUND":
      return `${label} is no longer open.`;
    case "NOT_AUTHOR":
      return `Only the author of ${label} can request a re-review.`;
    case "NO_REVIEWERS_SELECTED":
      return `None of the chosen people is a reviewer on ${label}.`;
  }
}

interface ReviewerCandidate {
  id: string;
  displayName: string;
  githubLogin: string | null;
}

function resolveReviewers(
  requested: string[] | undefined,
  candidates: ReviewerCandidate[]
): { ok: true; users: ReviewerCandidate[] } | { ok: false; outcome: ToolOutcome } {
  const names = (requested ?? []).map((name) => name.trim().replace(/^@/, "")).filter(Boolean);
  if (names.length === 0) return { ok: true, users: candidates };

  const chosen = new Map<string, ReviewerCandidate>();
  const unknown: string[] = [];

  for (const name of names) {
    const lower = name.toLowerCase();
    const exact = candidates.find(
      (candidate) =>
        candidate.githubLogin?.toLowerCase() === lower ||
        candidate.displayName.toLowerCase() === lower ||
        candidate.displayName.toLowerCase().split(/\s+/).includes(lower)
    );
    const match =
      exact ??
      findBestMatch(name, candidates, (candidate) => candidate.displayName)?.item ??
      findBestMatch(name, candidates, (candidate) => candidate.githubLogin ?? "")?.item;

    if (match) chosen.set(match.id, match);
    else unknown.push(name);
  }

  if (unknown.length > 0) {
    const available = candidates
      .map((candidate) => (candidate.githubLogin ? `${candidate.displayName} (${candidate.githubLogin})` : candidate.displayName))
      .join(", ");
    return {
      ok: false,
      outcome: fail(`Not a reviewer on this PR: ${unknown.join(", ")}. Reviewers: ${available}.`),
    };
  }

  return { ok: true, users: [...chosen.values()] };
}
