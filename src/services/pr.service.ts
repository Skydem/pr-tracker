import { prisma } from "../db/client.js";
import { userService } from "./user.service.js";
import type {
  PullRequest,
  PRReviewer,
  PRState,
  ReviewStatus,
  EventType,
} from "@prisma/client";
import type { GitHubUser, IncomingPullRequest } from "../types/github.types.js";

export interface PRWithReviewers extends PullRequest {
  reviewers: (PRReviewer & { user: { displayName: string; slackUserId: string | null } })[];
  author: { displayName: string; slackUserId: string | null };
}

export type RequestReReviewResult =
  | { ok: true; requestedIds: string[] }
  | { ok: false; reason: "NOT_FOUND" | "NOT_AUTHOR" | "NO_REVIEWERS_SELECTED" };

export type MarkReReviewedResult =
  | { ok: true }
  | { ok: false; reason: "NOT_FOUND" | "NOT_REVIEWER" | "NOT_AWAITING_RE_REVIEW" };

export class PRService {
  async createOrUpdatePR(incoming: IncomingPullRequest): Promise<PRWithReviewers> {
    const author = await userService.findOrCreateGithubUser(incoming.author);
    const key = {
      provider: "GITHUB" as const,
      bitbucketId: incoming.number,
      repositorySlug: incoming.repo,
      workspaceSlug: incoming.owner,
    };

    const existingPR = await prisma.pullRequest.findUnique({
      where: { provider_bitbucketId_repositorySlug_workspaceSlug: key },
    });

    const fields = {
      title: incoming.title,
      sourceBranch: incoming.sourceBranch,
      destBranch: incoming.destBranch,
      state: incoming.state,
      isDraft: incoming.isDraft,
      url: incoming.url,
    };

    let pr: PullRequest;

    if (existingPR) {
      const authorId = await this.authorFromAssignees(existingPR.authorId, incoming.assignees);
      pr = await prisma.pullRequest.update({
        where: { id: existingPR.id },
        data: { ...fields, authorId, sourceCommitHash: incoming.headSha || existingPR.sourceCommitHash },
      });
      if (authorId !== existingPR.authorId) {
        await prisma.pRReviewer.deleteMany({ where: { pullRequestId: pr.id, userId: authorId } });
      }

      if (
        incoming.headSha &&
        existingPR.sourceCommitHash !== null &&
        existingPR.sourceCommitHash !== incoming.headSha
      ) {
        await this.logEvent(pr.id, "PR_COMMITS_PUSHED", incoming.author.id, {
          from: existingPR.sourceCommitHash,
          to: incoming.headSha,
        });
      }
    } else {
      try {
        pr = await prisma.pullRequest.create({
          data: { ...key, ...fields, sourceCommitHash: incoming.headSha || null, authorId: author.id },
        });
      } catch (error) {
        if ((error as { code?: unknown }).code !== "P2002") throw error;
        pr = await prisma.pullRequest.findUniqueOrThrow({
          where: { provider_bitbucketId_repositorySlug_workspaceSlug: key },
        });
      }
    }

    await this.addReviewers(pr.id, incoming.reviewers);

    for (const verdict of incoming.reviewerVerdicts ?? []) {
      await this.updateReviewerStatus(pr.id, verdict.user.id, verdict.status);
    }

    return this.getPRWithReviewers(pr.id);
  }

  /**
   * Assignees are the PR's author (the Bitbucket migration opened every PR from
   * one account). The current author stays while still assigned; with nobody
   * assigned the author is left as it is.
   */
  private async authorFromAssignees(currentAuthorId: string, assignees: GitHubUser[]): Promise<string> {
    if (assignees.length === 0) return currentAuthorId;
    const users = await Promise.all(assignees.map((assignee) => userService.findOrCreateGithubUser(assignee)));
    return users.some((user) => user.id === currentAuthorId) ? currentAuthorId : users[0]!.id;
  }

  async addReviewers(pullRequestId: string, reviewers: GitHubUser[]): Promise<string[]> {
    if (reviewers.length === 0) return [];

    const pr = await prisma.pullRequest.findUnique({ where: { id: pullRequestId }, select: { authorId: true } });
    const existing = await prisma.pRReviewer.findMany({ where: { pullRequestId } });
    const existingUserIds = new Set(existing.map((reviewer) => reviewer.userId));
    const users = await Promise.all(reviewers.map((reviewer) => userService.findOrCreateGithubUser(reviewer)));
    const added = [...new Set(users.map((user) => user.id))].filter(
      (id) => !existingUserIds.has(id) && id !== pr?.authorId
    );

    if (added.length > 0) {
      await prisma.pRReviewer.createMany({
        data: added.map((userId) => ({ pullRequestId, userId, status: "PENDING" as const })),
        skipDuplicates: true,
      });
    }

    return added;
  }

  async removeReviewer(pullRequestId: string, githubId: number): Promise<void> {
    const user = await userService.getUserByGithubId(githubId);
    if (!user) return;
    await prisma.pRReviewer.deleteMany({ where: { pullRequestId, userId: user.id } });
  }

  async updateReviewerStatus(
    pullRequestId: string,
    githubId: number,
    status: ReviewStatus
  ): Promise<void> {
    const user = await userService.getUserByGithubId(githubId);
    if (!user) return;

    await prisma.pRReviewer.updateMany({
      where: {
        pullRequestId,
        userId: user.id,
      },
      data: { status },
    });
  }

  async logEvent(
    pullRequestId: string,
    eventType: EventType,
    actorGithubId: number,
    payload?: object
  ): Promise<void> {
    const actor = await userService.getUserByGithubId(actorGithubId);
    if (!actor) return;

    await prisma.pREvent.create({
      data: {
        pullRequestId,
        eventType,
        actorId: actor.id,
        payload: payload ?? undefined,
      },
    });
  }

  async getPRWithReviewers(prId: string): Promise<PRWithReviewers> {
    const pr = await prisma.pullRequest.findUniqueOrThrow({
      where: { id: prId },
      include: {
        reviewers: {
          include: {
            user: {
              select: { displayName: true, slackUserId: true },
            },
          },
        },
        author: {
          select: { displayName: true, slackUserId: true },
        },
      },
    });

    return pr as PRWithReviewers;
  }

  async getPRByNumber(
    number: number,
    repositorySlug: string,
    workspaceSlug: string
  ): Promise<PRWithReviewers | null> {
    const pr = await prisma.pullRequest.findFirst({
      where: {
        provider: "GITHUB",
        bitbucketId: number,
        repositorySlug: { equals: repositorySlug, mode: "insensitive" },
        workspaceSlug: { equals: workspaceSlug, mode: "insensitive" },
      },
      include: {
        reviewers: {
          include: {
            user: {
              select: { displayName: true, slackUserId: true },
            },
          },
        },
        author: {
          select: { displayName: true, slackUserId: true },
        },
      },
    });

    return pr as PRWithReviewers | null;
  }

  async getUserPRs(userId: string): Promise<PRWithReviewers[]> {
    const prs = await prisma.pullRequest.findMany({
      where: {
        authorId: userId,
        state: "OPEN",
      },
      include: {
        reviewers: {
          include: {
            user: {
              select: { displayName: true, slackUserId: true },
            },
          },
        },
        author: {
          select: { displayName: true, slackUserId: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    return prs as PRWithReviewers[];
  }

  async getPRsAwaitingReview(userId: string): Promise<PRWithReviewers[]> {
    const reviews = await prisma.pRReviewer.findMany({
      where: {
        userId,
        status: "PENDING",
        pullRequest: {
          state: "OPEN",
        },
      },
      include: {
        pullRequest: {
          include: {
            reviewers: {
              include: {
                user: {
                  select: { displayName: true, slackUserId: true },
                },
              },
            },
            author: {
              select: { displayName: true, slackUserId: true },
            },
          },
        },
      },
      orderBy: { pullRequest: { updatedAt: "desc" } },
    });

    return reviews.map((r) => r.pullRequest) as PRWithReviewers[];
  }

  async areAllReviewersApproved(pullRequestId: string): Promise<boolean> {
    const reviewers = await prisma.pRReviewer.findMany({
      where: { pullRequestId },
    });

    if (reviewers.length === 0) return false;

    return reviewers.every((r) => r.status === "APPROVED");
  }

  async getReviewersWithStatus(
    pullRequestId: string,
    status: ReviewStatus
  ): Promise<{ userId: string; slackUserId: string | null }[]> {
    const reviewers = await prisma.pRReviewer.findMany({
      where: {
        pullRequestId,
        status,
      },
      include: {
        user: {
          select: { id: true, slackUserId: true },
        },
      },
    });

    return reviewers.map((r) => ({
      userId: r.user.id,
      slackUserId: r.user.slackUserId,
    }));
  }

  async requestReReview(
    pullRequestId: string,
    requesterId: string,
    reviewerIds: string[]
  ): Promise<RequestReReviewResult> {
    const pr = await prisma.pullRequest.findUnique({
      where: { id: pullRequestId },
      include: { reviewers: true },
    });

    if (!pr || pr.state !== "OPEN") return { ok: false, reason: "NOT_FOUND" };
    if (pr.authorId !== requesterId) return { ok: false, reason: "NOT_AUTHOR" };

    const eligibleReviewerIds = new Set(pr.reviewers.map((r) => r.userId));
    const targetIds = reviewerIds.filter((id) => eligibleReviewerIds.has(id));

    if (targetIds.length === 0) return { ok: false, reason: "NO_REVIEWERS_SELECTED" };

    await prisma.pRReviewer.updateMany({
      where: { pullRequestId, userId: { in: targetIds } },
      data: { status: "PENDING" },
    });

    for (const reviewerId of targetIds) {
      await prisma.pREvent.create({
        data: {
          pullRequestId,
          eventType: "PR_RE_REVIEW_REQUESTED",
          actorId: reviewerId,
          payload: { requestedBy: requesterId },
        },
      });
    }

    return { ok: true, requestedIds: targetIds };
  }

  async markReReviewed(
    pullRequestId: string,
    reviewerId: string
  ): Promise<MarkReReviewedResult> {
    const pr = await prisma.pullRequest.findUnique({
      where: { id: pullRequestId },
      include: { reviewers: true, events: true },
    });

    if (!pr || pr.state !== "OPEN") return { ok: false, reason: "NOT_FOUND" };

    const reviewer = pr.reviewers.find((r) => r.userId === reviewerId);
    if (!reviewer) return { ok: false, reason: "NOT_REVIEWER" };
    if (reviewer.status !== "PENDING") return { ok: false, reason: "NOT_AWAITING_RE_REVIEW" };

    const lastVerdict = pr.events
      .filter(
        (event) =>
          event.actorId === reviewerId &&
          (event.eventType === "PR_APPROVED" || event.eventType === "PR_CHANGES_REQUESTED")
      )
      .reduce<(typeof pr.events)[number] | null>(
        (latest, event) => (latest === null || event.createdAt > latest.createdAt ? event : latest),
        null
      );

    if (!lastVerdict) return { ok: false, reason: "NOT_AWAITING_RE_REVIEW" };

    await prisma.pRReviewer.updateMany({
      where: { pullRequestId, userId: reviewerId },
      data: { status: lastVerdict.eventType === "PR_APPROVED" ? "APPROVED" : "CHANGES_REQUESTED" },
    });

    await prisma.pREvent.create({
      data: {
        pullRequestId,
        eventType: "PR_RE_REVIEWED",
        actorId: reviewerId,
      },
    });

    return { ok: true };
  }

  async updatePRState(pullRequestId: string, state: PRState): Promise<void> {
    await prisma.pullRequest.update({
      where: { id: pullRequestId },
      data: { state },
    });
  }
}

export const prService = new PRService();
