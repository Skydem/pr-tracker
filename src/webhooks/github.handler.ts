import type { Request, Response, Router } from "express";
import { Router as createRouter } from "express";
import crypto from "crypto";
import { config } from "../config/env.js";
import { prisma } from "../db/client.js";
import { prService, type PRWithReviewers } from "../services/pr.service.js";
import { userService } from "../services/user.service.js";
import { notificationService } from "../services/notification.service.js";
import { commentDebouncer } from "../services/comment-debouncer.service.js";
import { commitService } from "../services/commit.service.js";
import { importPullRequest } from "../github/import.js";
import { isBot, toIncomingPullRequest, verdictFromReviewState } from "../github/pull-request.js";
import {
  currentPullRequest,
  isTeamRequested,
  requestedTeamReviewers,
  teamReviewers,
  toIncomingWithTeams,
} from "../github/teams.js";
import type {
  GitHubIssueCommentEvent,
  GitHubPullRequestEvent,
  GitHubPullRequestReviewCommentEvent,
  GitHubPullRequestReviewEvent,
  GitHubRepository,
  GitHubTeam,
  GitHubUser,
} from "../types/github.types.js";

const NEW_PR_GRACE_MS = 60_000;

export interface RequestWithRawBody extends Request {
  rawBody?: Buffer;
}

export function verifyGitHubSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!config.github.webhookSecret) return true;
  if (!signature?.startsWith("sha256=")) return false;

  const expected = Buffer.from(
    `sha256=${crypto.createHmac("sha256", config.github.webhookSecret).update(rawBody).digest("hex")}`
  );
  const actual = Buffer.from(signature);

  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function createGitHubWebhookRouter(): Router {
  const router = createRouter();

  router.post("/", async (req: RequestWithRawBody, res: Response) => {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));

    if (!verifyGitHubSignature(rawBody, req.headers["x-hub-signature-256"] as string | undefined)) {
      res.status(401).json({ error: "Invalid signature" });
      return;
    }

    const eventName = req.headers["x-github-event"] as string | undefined;

    try {
      await handleGitHubEvent(eventName ?? "", req.body);
      res.status(200).json({ success: true });
    } catch (error) {
      console.error("GitHub webhook handler error:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}

export async function handleGitHubEvent(eventName: string, payload: unknown): Promise<void> {
  const body = payload as { action?: string; repository?: GitHubRepository };
  console.log(`Received GitHub event: ${eventName}${body.action ? `.${body.action}` : ""}`);

  if (eventName === "ping") return;
  if (body.repository && !isTrackedRepository(body.repository)) {
    console.log(`Ignoring event for untracked repository ${body.repository.full_name}`);
    return;
  }

  switch (eventName) {
    case "pull_request":
      await handlePullRequestEvent(payload as GitHubPullRequestEvent);
      break;
    case "pull_request_review":
      await handleReviewEvent(payload as GitHubPullRequestReviewEvent);
      break;
    case "pull_request_review_comment":
      await handleReviewCommentEvent(payload as GitHubPullRequestReviewCommentEvent);
      break;
    case "issue_comment":
      await handleIssueCommentEvent(payload as GitHubIssueCommentEvent);
      break;
    default:
      console.log(`Unhandled GitHub event: ${eventName}`);
  }
}

export function isTrackedRepository(repository: GitHubRepository): boolean {
  if (config.github.repos.length === 0) return true;
  return config.github.repos.some((repo) => repo.toLowerCase() === repository.full_name.toLowerCase());
}

async function handlePullRequestEvent(event: GitHubPullRequestEvent): Promise<void> {
  switch (event.action) {
    case "opened":
      await handlePROpened(event);
      break;
    case "synchronize":
      await handlePRUpdated(event, { pushed: true });
      break;
    case "edited":
    case "assigned":
    case "unassigned":
    case "reopened":
    case "ready_for_review":
    case "converted_to_draft":
      await handlePRUpdated(event, { pushed: false });
      break;
    case "review_requested":
      await handleReviewRequested(event);
      break;
    case "review_request_removed":
      await handleReviewRequestRemoved(event);
      break;
    case "closed":
      await handlePRClosed(event);
      break;
    default:
      console.log(`Unhandled pull_request action: ${event.action}`);
  }
}

async function handlePROpened(event: GitHubPullRequestEvent): Promise<void> {
  await userService.findOrCreateGithubUser(event.sender);

  const pr = await prService.createOrUpdatePR(await toIncomingWithTeams(event.pull_request));
  await commitService.syncCommitsSafely(pr.id);

  await prService.logEvent(pr.id, "PR_CREATED", event.sender.id, {
    title: event.pull_request.title,
    reviewers: pr.reviewers.map((reviewer) => reviewer.user.displayName),
  });

  await notificationService.notifyReviewersOnPRCreated(pr);
}

async function handlePRUpdated(event: GitHubPullRequestEvent, options: { pushed: boolean }): Promise<void> {
  await userService.findOrCreateGithubUser(event.sender);

  const pr = await prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request));
  const sync = await commitService.syncCommitsSafely(pr.id);

  await prService.logEvent(pr.id, "PR_UPDATED", event.sender.id);

  if (sync.extended.length > 0) {
    await notificationService.notifyReviewersOnRequestExtended(pr, sync.extended);
  }

  if (options.pushed) {
    await notificationService.notifyReviewersOnPRUpdated(pr);
  }
}

async function handleReviewRequested(event: GitHubPullRequestEvent): Promise<void> {
  if (event.requested_team) {
    await handleTeamReviewRequested(event, event.requested_team);
    return;
  }

  const requested = event.requested_reviewer;
  if (!requested || isBot(requested)) return;

  const existingPR = await findPR(event.repository, event.pull_request.number);
  const reviewer = await userService.findOrCreateGithubUser(requested);
  const authorId =
    existingPR?.authorId ?? (await userService.findOrCreateGithubUser(toIncomingPullRequest(event.pull_request).author)).id;
  if (reviewer.id === authorId) {
    return;
  }
  const wasReviewer = existingPR?.reviewers.some((entry) => entry.userId === reviewer.id) ?? false;
  const hasVerdict = existingPR ? await hasReviewedBefore(existingPR, reviewer.id) : false;

  const pr = await prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request));

  if (wasReviewer && hasVerdict) {
    const requester = await userService.findOrCreateGithubUser(event.sender);
    await prisma.pRReviewer.updateMany({
      where: { pullRequestId: pr.id, userId: reviewer.id },
      data: { status: "PENDING" },
    });
    await prisma.pREvent.create({
      data: {
        pullRequestId: pr.id,
        eventType: "PR_RE_REVIEW_REQUESTED",
        actorId: reviewer.id,
        payload: { requestedBy: requester.id, source: "github" },
      },
    });
    await notificationService.notifyReviewersOnReReviewRequested(
      await prService.getPRWithReviewers(pr.id),
      [reviewer.id],
      requester.displayName
    );
    return;
  }

  if (!wasReviewer && isEstablished(existingPR)) {
    await notificationService.notifyAddedReviewers(pr, [reviewer.id]);
  }
}

async function handleTeamReviewRequested(event: GitHubPullRequestEvent, team: GitHubTeam): Promise<void> {
  const members = await teamReviewers(event.pull_request, team);
  if (!members) return;

  const current = await currentPullRequest(event.pull_request);
  if (current && !isTeamRequested(current, team)) return;

  const existingPR = await findPR(event.repository, event.pull_request.number);
  const { id } = existingPR ?? (await prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request)));
  const addedIds = await prService.addReviewers(id, members);

  if (addedIds.length > 0 && isEstablished(existingPR)) {
    await notificationService.notifyAddedReviewers(await prService.getPRWithReviewers(id), addedIds);
  }
}

function isEstablished(existingPR: PRWithReviewers | null): boolean {
  return existingPR !== null && Date.now() - existingPR.createdAt.getTime() > NEW_PR_GRACE_MS;
}

async function handleReviewRequestRemoved(event: GitHubPullRequestEvent): Promise<void> {
  const pr = await prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request));

  if (event.requested_team) {
    await removeTeamReviewers(event, event.requested_team, pr);
    return;
  }

  const removed = event.requested_reviewer;
  if (!removed) return;
  const { reviewers: viaTeams } = await requestedTeamReviewers(event.pull_request);
  if (viaTeams.some((member) => member.id === removed.id)) return;
  await prService.removeReviewer(pr.id, removed.id);
}

async function removeTeamReviewers(
  event: GitHubPullRequestEvent,
  team: GitHubTeam,
  pr: PRWithReviewers
): Promise<void> {
  const current = await currentPullRequest(event.pull_request);
  if (!current || isTeamRequested(current, team)) return;

  const [members, viaOtherTeams] = await Promise.all([
    teamReviewers(current, team),
    requestedTeamReviewers(current),
  ]);
  if (!members || !viaOtherTeams.complete) return;

  const stillRequestedIds = new Set(
    [...(current.requested_reviewers ?? []), ...viaOtherTeams.reviewers].map((user) => user.id)
  );

  for (const member of members) {
    if (stillRequestedIds.has(member.id)) continue;
    const user = await userService.getUserByGithubId(member.id);
    if (!user || (await hasReviewedBefore(pr, user.id))) continue;
    await prService.removeReviewer(pr.id, member.id);
  }
}

async function handlePRClosed(event: GitHubPullRequestEvent): Promise<void> {
  await userService.findOrCreateGithubUser(event.sender);
  const incoming = toIncomingPullRequest(event.pull_request);
  const pr = await prService.createOrUpdatePR(incoming);

  await prService.updatePRState(pr.id, incoming.state === "MERGED" ? "MERGED" : "DECLINED");
  await prService.logEvent(pr.id, incoming.state === "MERGED" ? "PR_MERGED" : "PR_DECLINED", event.sender.id);
}

async function handleReviewEvent(event: GitHubPullRequestReviewEvent): Promise<void> {
  const reviewerUser = event.review.user;
  if (!reviewerUser) return;

  if (event.action === "dismissed") {
    const pr = await prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request));
    const reviewer = await userService.getUserByGithubId(reviewerUser.id);
    const stored = pr.reviewers.find((entry) => entry.userId === reviewer?.id);
    if (stored?.status === "APPROVED") return;
    await prService.updateReviewerStatus(pr.id, reviewerUser.id, "PENDING");
    return;
  }

  if (event.action !== "submitted") return;

  const verdict = verdictFromReviewState(event.review.state);

  if (verdict === "APPROVED" || verdict === "CHANGES_REQUESTED") {
    if (isBot(reviewerUser)) return;
    await handleVerdict(event, reviewerUser, verdict);
    return;
  }

  if (event.review.state.toUpperCase() === "COMMENTED" && !isBot(reviewerUser)) {
    await handleCommentReview(event, reviewerUser);
  }

  if (event.review.body?.trim()) {
    await handleComment(event.repository, event.pull_request.number, reviewerUser, () =>
      prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request))
    );
  }
}

async function handleCommentReview(event: GitHubPullRequestReviewEvent, reviewerUser: GitHubUser): Promise<void> {
  const pr = await prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request));
  const reviewer = await userService.findOrCreateGithubUser(reviewerUser);
  const stored = pr.reviewers.find((entry) => entry.userId === reviewer.id);
  if (!stored) return;

  await prService.logEvent(pr.id, "PR_REVIEW_COMMENTED", reviewerUser.id, { reviewer: reviewer.displayName });
  await commitService.resolvePendingOnVerdict(pr.id, reviewer.id);
  if (stored.status !== "APPROVED") {
    await prService.updateReviewerStatus(pr.id, reviewerUser.id, "CHANGES_REQUESTED");
  }
}

async function handleVerdict(
  event: GitHubPullRequestReviewEvent,
  reviewerUser: GitHubUser,
  verdict: "APPROVED" | "CHANGES_REQUESTED"
): Promise<void> {
  const pr = await prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request));
  const reviewer = await userService.findOrCreateGithubUser(reviewerUser);
  if (reviewer.id === pr.authorId) return;

  await prService.addReviewers(pr.id, [reviewerUser]);
  await prService.updateReviewerStatus(pr.id, reviewerUser.id, verdict);
  await commitService.resolvePendingOnVerdict(pr.id, reviewer.id);

  if (verdict === "APPROVED") {
    await prService.logEvent(pr.id, "PR_APPROVED", reviewerUser.id, { approver: reviewer.displayName });
    await notificationService.notifyAuthorOnAllApproved(await prService.getPRWithReviewers(pr.id));
    return;
  }

  await prService.logEvent(pr.id, "PR_CHANGES_REQUESTED", reviewerUser.id, { reviewer: reviewer.displayName });
  await notificationService.notifyAuthorOnChangesRequested(
    await prService.getPRWithReviewers(pr.id),
    reviewer.displayName
  );
}

async function handleReviewCommentEvent(event: GitHubPullRequestReviewCommentEvent): Promise<void> {
  if (event.action !== "created") return;
  await handleComment(event.repository, event.pull_request.number, event.comment.user, () =>
    prService.createOrUpdatePR(toIncomingPullRequest(event.pull_request))
  );
}

async function handleIssueCommentEvent(event: GitHubIssueCommentEvent): Promise<void> {
  if (event.action !== "created" || !event.issue.pull_request) return;
  await handleComment(event.repository, event.issue.number, event.comment.user, () =>
    importPullRequest(event.repository.owner.login, event.repository.name, event.issue.number)
  );
}

async function handleComment(
  repository: GitHubRepository,
  number: number,
  commenter: GitHubUser,
  loadMissingPR: () => Promise<PRWithReviewers | null>
): Promise<void> {
  const pr = (await findPR(repository, number)) ?? (await loadMissingPR());
  if (!pr) return;

  const user = await userService.findOrCreateGithubUser(commenter);

  await prService.logEvent(pr.id, "PR_COMMENT_ADDED", commenter.id, { commenter: user.displayName });
  commentDebouncer.bufferComment(pr, commenter.id, user.displayName);
}

async function findPR(repository: GitHubRepository, number: number): Promise<PRWithReviewers | null> {
  return prService.getPRByNumber(number, repository.name, repository.owner.login);
}

async function hasReviewedBefore(pr: PRWithReviewers, userId: string): Promise<boolean> {
  const reviewer = pr.reviewers.find((entry) => entry.userId === userId);
  if (reviewer && reviewer.status !== "PENDING") return true;
  const verdict = await prisma.pREvent.findFirst({
    where: {
      pullRequestId: pr.id,
      actorId: userId,
      eventType: { in: ["PR_APPROVED", "PR_CHANGES_REQUESTED", "PR_RE_REVIEWED", "PR_REVIEW_COMMENTED", "PR_COMMENT_ADDED", "PR_COMMITS_REVIEWED"] },
    },
    select: { id: true },
  });
  return verdict !== null;
}
