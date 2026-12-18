import type { CommitReviewMarkStatus } from "@prisma/client";
import type { ReviewEvent } from "./review-state.js";

export interface ReviewableCommit {
  hash: string;
  parentHash: string | null;
  patchKey: string;
  position: number;
  firstSeenAt: Date;
}

export interface CommitMark {
  reviewerId: string;
  patchKey: string;
  status: CommitReviewMarkStatus;
  requestedAt: Date | null;
}

const WHOLE_PR_REVIEW_EVENTS = new Set(["PR_APPROVED", "PR_CHANGES_REQUESTED", "PR_RE_REVIEWED", "PR_REVIEW_COMMENTED", "PR_COMMENT_ADDED", "PR_COMMITS_REVIEWED"]);

export function pendingCommitsFor<T extends ReviewableCommit>(
  reviewerId: string,
  commits: T[],
  marks: CommitMark[]
): T[] {
  const requested = new Set(
    marks
      .filter((mark) => mark.reviewerId === reviewerId && mark.status === "REQUESTED")
      .map((mark) => mark.patchKey)
  );
  return commits.filter((commit) => requested.has(commit.patchKey));
}

export function pendingCommitsSince(
  reviewerId: string,
  commits: ReviewableCommit[],
  marks: CommitMark[]
): Date | null {
  const activeKeys = new Set(commits.map((commit) => commit.patchKey));
  return marks.reduce<Date | null>((earliest, mark) => {
    if (mark.reviewerId !== reviewerId || mark.status !== "REQUESTED" || mark.requestedAt === null) {
      return earliest;
    }
    if (!activeKeys.has(mark.patchKey)) return earliest;
    return earliest === null || mark.requestedAt < earliest ? mark.requestedAt : earliest;
  }, null);
}

export function newCommitsSinceReview<T extends ReviewableCommit>(
  reviewerId: string,
  commits: T[],
  marks: CommitMark[],
  events: ReviewEvent[]
): T[] {
  const lastReviewAt = lastWholeReviewAt(reviewerId, events);
  if (lastReviewAt === null) return [];

  const marked = new Set(
    marks.filter((mark) => mark.reviewerId === reviewerId).map((mark) => mark.patchKey)
  );

  return commits.filter((commit) => commit.firstSeenAt > lastReviewAt && !marked.has(commit.patchKey));
}

function lastWholeReviewAt(reviewerId: string, events: ReviewEvent[]): Date | null {
  return events.reduce<Date | null>((latest, event) => {
    if (event.actorId !== reviewerId || !WHOLE_PR_REVIEW_EVENTS.has(event.eventType)) return latest;
    return latest === null || event.createdAt > latest ? event.createdAt : latest;
  }, null);
}
