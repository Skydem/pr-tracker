import type { EventType, ReviewStatus } from "@prisma/client";

export type ReviewerState =
  | "AWAITING_FIRST_REVIEW"
  | "AWAITING_RE_REVIEW"
  | "CHANGES_REQUESTED"
  | "APPROVED";

export type PRHeadlineState =
  | "BLOCKED"
  | "AWAITING_RE_REVIEW"
  | "AWAITING_FIRST_REVIEW"
  | "READY_TO_MERGE"
  | "NO_REVIEWERS";

export interface ReviewEvent {
  eventType: EventType;
  actorId: string;
  createdAt: Date;
}

export const REVIEWER_STATE_LABELS: Record<ReviewerState, string> = {
  AWAITING_FIRST_REVIEW: "Awaiting first review",
  AWAITING_RE_REVIEW: "Awaiting re-review",
  CHANGES_REQUESTED: "Changes requested",
  APPROVED: "Approved",
};

export const PR_STATE_LABELS: Record<PRHeadlineState, string> = {
  BLOCKED: "Changes requested",
  AWAITING_RE_REVIEW: "Awaiting re-review",
  AWAITING_FIRST_REVIEW: "Awaiting first review",
  READY_TO_MERGE: "Ready to merge",
  NO_REVIEWERS: "No reviewers",
};

const PR_STATE_ORDER: PRHeadlineState[] = [
  "BLOCKED",
  "AWAITING_RE_REVIEW",
  "AWAITING_FIRST_REVIEW",
  "READY_TO_MERGE",
  "NO_REVIEWERS",
];

export function deriveReviewerState(
  status: ReviewStatus,
  userId: string,
  events: ReviewEvent[],
  pendingCommitsSince: Date | null = null
): ReviewerState {
  return resolveReviewerVerdict(new Date(0), status, userId, events, pendingCommitsSince).state;
}

/**
 * When this reviewer's current state actually began — not the last time
 * anything happened on the PR. A reviewer who never reviewed has been
 * waiting since the PR was opened, even if someone else reviewed since;
 * a reviewer awaiting re-review has been waiting since the push (or manual
 * re-review request) that invalidated their verdict, not since their
 * original verdict.
 */
export function deriveReviewerStateSince(
  prCreatedAt: Date,
  status: ReviewStatus,
  userId: string,
  events: ReviewEvent[],
  pendingCommitsSince: Date | null = null
): Date {
  return resolveReviewerVerdict(prCreatedAt, status, userId, events, pendingCommitsSince).since;
}

function resolveReviewerVerdict(
  prCreatedAt: Date,
  status: ReviewStatus,
  userId: string,
  events: ReviewEvent[],
  pendingCommitsSince: Date | null
): { state: ReviewerState; since: Date } {
  const effective = effectiveVerdictBy(userId, events);
  const lastVerdict = effective?.verdict ?? null;
  const hasReviewedBefore = lastVerdict !== null || status !== "PENDING";

  if (pendingCommitsSince !== null && hasReviewedBefore) {
    return { state: "AWAITING_RE_REVIEW", since: pendingCommitsSince };
  }

  if (lastVerdict === null) {
    if (status === "CHANGES_REQUESTED") return { state: "CHANGES_REQUESTED", since: prCreatedAt };
    if (status === "APPROVED") return { state: "APPROVED", since: prCreatedAt };
    return { state: "AWAITING_FIRST_REVIEW", since: prCreatedAt };
  }

  if (lastVerdict.eventType === "PR_APPROVED") {
    const requestedSince = earliestManualRequestAfter(userId, lastVerdict.createdAt, events);
    if (status === "PENDING" && requestedSince !== null) {
      return { state: "AWAITING_RE_REVIEW", since: requestedSince };
    }
    return { state: "APPROVED", since: lastVerdict.createdAt };
  }

  if (status === "PENDING" && !effective!.reviewedWithoutVerdict) {
    const since =
      earliestReReviewTriggerAfter(userId, lastVerdict.createdAt, events) ?? lastVerdict.createdAt;
    return { state: "AWAITING_RE_REVIEW", since };
  }

  const pushSince = earliestReReviewTriggerAfter(userId, lastVerdict.createdAt, events);
  if (pushSince !== null) return { state: "AWAITING_RE_REVIEW", since: pushSince };

  return { state: "CHANGES_REQUESTED", since: lastVerdict.createdAt };
}

function earliestReReviewTriggerAfter(
  userId: string,
  after: Date,
  events: ReviewEvent[]
): Date | null {
  return events.reduce<Date | null>((earliest, event) => {
    const isPush = event.eventType === "PR_COMMITS_PUSHED";
    const isManualRequest =
      event.eventType === "PR_RE_REVIEW_REQUESTED" && event.actorId === userId;
    if ((!isPush && !isManualRequest) || event.createdAt <= after) return earliest;
    return earliest === null || event.createdAt < earliest ? event.createdAt : earliest;
  }, null);
}

function earliestManualRequestAfter(userId: string, after: Date, events: ReviewEvent[]): Date | null {
  return events.reduce<Date | null>((earliest, event) => {
    const isManualRequest = event.eventType === "PR_RE_REVIEW_REQUESTED" && event.actorId === userId;
    if (!isManualRequest || event.createdAt <= after) return earliest;
    return earliest === null || event.createdAt < earliest ? event.createdAt : earliest;
  }, null);
}

const REVIEWED_WITHOUT_VERDICT_EVENTS: EventType[] = ["PR_REVIEW_COMMENTED", "PR_COMMENT_ADDED", "PR_COMMITS_REVIEWED"];

interface EffectiveVerdict {
  verdict: ReviewEvent;
  reviewedWithoutVerdict: boolean;
}

function effectiveVerdictBy(userId: string, events: ReviewEvent[]): EffectiveVerdict | null {
  const decision = lastVerdictBy(userId, events);
  const decisionOnly = decision === null ? null : { verdict: decision, reviewedWithoutVerdict: false };
  const lastLook = lastReviewWithoutVerdictBy(userId, events);
  if (lastLook === null) return decisionOnly;
  if (decision !== null && lastLook.createdAt <= decision.createdAt) return decisionOnly;
  if (decision?.eventType === "PR_APPROVED") {
    const eventsBeforeLook = events.filter((event) => event.createdAt < lastLook.createdAt);
    const askedAgain = earliestManualRequestAfter(userId, decision.createdAt, eventsBeforeLook) !== null;
    if (!askedAgain) return decisionOnly;
  }
  return { verdict: { ...lastLook, eventType: "PR_CHANGES_REQUESTED" }, reviewedWithoutVerdict: true };
}

function lastReviewWithoutVerdictBy(userId: string, events: ReviewEvent[]): ReviewEvent | null {
  return events.reduce<ReviewEvent | null>((latest, event) => {
    if (event.actorId !== userId || !REVIEWED_WITHOUT_VERDICT_EVENTS.includes(event.eventType)) return latest;
    return latest === null || event.createdAt > latest.createdAt ? event : latest;
  }, null);
}

function lastVerdictBy(userId: string, events: ReviewEvent[]): ReviewEvent | null {
  return events.reduce<ReviewEvent | null>((latest, event) => {
    if (event.actorId !== userId) return latest;
    if (event.eventType !== "PR_APPROVED" && event.eventType !== "PR_CHANGES_REQUESTED") {
      return latest;
    }
    return latest === null || event.createdAt > latest.createdAt ? event : latest;
  }, null);
}

function lastPushTime(events: ReviewEvent[]): Date | null {
  return events.reduce<Date | null>((latest, event) => {
    if (event.eventType !== "PR_COMMITS_PUSHED") return latest;
    return latest === null || event.createdAt > latest ? event.createdAt : latest;
  }, null);
}

export function derivePRState(reviewerStates: ReviewerState[]): PRHeadlineState {
  if (reviewerStates.length === 0) return "NO_REVIEWERS";
  if (reviewerStates.includes("CHANGES_REQUESTED")) return "BLOCKED";
  if (reviewerStates.includes("AWAITING_RE_REVIEW")) return "AWAITING_RE_REVIEW";
  if (reviewerStates.includes("AWAITING_FIRST_REVIEW")) return "AWAITING_FIRST_REVIEW";
  return "READY_TO_MERGE";
}

export function comparePRState(a: PRHeadlineState, b: PRHeadlineState): number {
  return PR_STATE_ORDER.indexOf(a) - PR_STATE_ORDER.indexOf(b);
}

export function isAwaitingAction(state: ReviewerState): boolean {
  return state === "AWAITING_FIRST_REVIEW" || state === "AWAITING_RE_REVIEW";
}

export function isStale(lastActivityAt: Date, now: Date, thresholdDays: number): boolean {
  const thresholdMs = thresholdDays * 24 * 60 * 60 * 1000;
  return now.getTime() - lastActivityAt.getTime() >= thresholdMs;
}

export function formatAge(milliseconds: number): string {
  if (milliseconds < 0) return "0m";

  const totalMinutes = Math.floor(milliseconds / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return `${hours}h`;
  return `${minutes}m`;
}

export function initials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "??";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}
