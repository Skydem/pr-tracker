import {
  commitService,
  type MarkFromLinkResult,
  type RequestCommitReviewResult,
} from "./commit.service.js";
import { prService, type RequestReReviewResult } from "./pr.service.js";
import { notificationService } from "./notification.service.js";

export interface ActingReviewer {
  userId: string;
  displayName: string;
}

export type MarkAllPendingResult =
  | { ok: true; reviewedCommits: number; remaining: number }
  | { ok: false; reason: "NOT_FOUND" | "NOT_REVIEWER" | "NOT_AWAITING_RE_REVIEW" };

export async function markAllPendingReviewed(
  pullRequestId: string,
  reviewer: ActingReviewer
): Promise<MarkAllPendingResult> {
  const commitResult = await commitService.markReviewed(pullRequestId, reviewer.userId, "ALL_PENDING");
  if (!commitResult.ok && commitResult.reason !== "NOTHING_TO_MARK") {
    return { ok: false, reason: commitResult.reason };
  }

  const legacyResult = await prService.markReReviewed(pullRequestId, reviewer.userId);

  if (!commitResult.ok && !legacyResult.ok) return legacyResult;

  const pr = await prService.getPRWithReviewers(pullRequestId).catch(() => null);

  if (commitResult.ok) {
    if (pr) {
      await notificationService.notifyAuthorOnCommitsReviewed(
        pr,
        reviewer.displayName,
        commitResult.reviewed,
        commitResult.remaining
      );
    }
    return { ok: true, reviewedCommits: commitResult.reviewed, remaining: commitResult.remaining };
  }

  if (pr) await notificationService.notifyAuthorOnReReviewed(pr, reviewer.displayName);
  return { ok: true, reviewedCommits: 0, remaining: 0 };
}

export async function requestWholeReReview(
  pullRequestId: string,
  requester: ActingReviewer,
  reviewerIds: string[]
): Promise<RequestReReviewResult> {
  const result = await prService.requestReReview(pullRequestId, requester.userId, reviewerIds);

  if (!result.ok) return result;

  const pr = await prService.getPRWithReviewers(pullRequestId).catch(() => null);
  if (pr) {
    await notificationService.notifyReviewersOnReReviewRequested(pr, result.requestedIds, requester.displayName);
  }

  return result;
}

export async function requestCommitReview(
  pullRequestId: string,
  requester: ActingReviewer,
  reviewerIds: string[],
  fromHash: string
): Promise<RequestCommitReviewResult> {
  const result = await commitService.requestReview(pullRequestId, requester.userId, reviewerIds, fromHash);

  if (!result.ok) return result;

  const pr = await prService.getPRWithReviewers(pullRequestId).catch(() => null);
  if (pr) {
    await notificationService.notifyReviewersOnCommitReviewRequested(
      pr,
      result.requestedIds,
      requester.displayName,
      result.commits.map((commit) => ({ hash: commit.hash, message: commit.message })),
      result.link
    );
  }

  return result;
}

export async function markLinkReviewed(
  reviewer: ActingReviewer,
  link: string,
  preferredPullRequestId?: string
): Promise<MarkFromLinkResult> {
  const result = await commitService.markReviewedFromLink(reviewer.userId, link, preferredPullRequestId);
  if (!result.ok) return result;

  const pr = await prService.getPRWithReviewers(result.pullRequest.id).catch(() => null);
  if (pr) {
    await notificationService.notifyAuthorOnCommitsReviewed(pr, reviewer.displayName, result.reviewed, result.remaining);
  }

  return result;
}

export function describeLinkFailure(result: Exclude<MarkFromLinkResult, { ok: true }>): string {
  switch (result.reason) {
    case "INVALID_LINK":
      return "That is not a GitHub commit, PR commit or PR commit-range link.";
    case "PR_NOT_FOUND":
      return "No open pull request in the tracker contains that commit.";
    case "COMMITS_NOT_FOUND":
      return "The pull request was found, but those commits are not part of it (anymore).";
    case "AMBIGUOUS":
      return `That commit is in several open pull requests: ${result.candidates
        .map((candidate) => `#${candidate.bitbucketId} ${candidate.title}`)
        .join(", ")}.`;
    case "NOT_REVIEWER":
      return "You are not a reviewer on that pull request.";
    case "NOTHING_TO_MARK":
      return "There is nothing to mark on that pull request.";
    case "NOT_FOUND":
      return "Pull request not found.";
  }
}
