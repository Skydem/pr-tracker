import { prService, type PRWithReviewers } from "./pr.service.js";
import { slackService, type AiReviewOutcome, type SlackCommitLine } from "./slack.service.js";
import { commitService } from "./commit.service.js";
import type { HurryTarget } from "./dashboard.service.js";

export class NotificationService {
  private async isUserMuted(slackUserId: string): Promise<boolean> {
    const { prisma } = await import("../db/client.js");
    const user = await prisma.user.findUnique({
      where: { slackUserId },
      select: { notificationsMuted: true },
    });
    return user?.notificationsMuted ?? false;
  }

  private async getWatchers(excludeSlackUserIds: string[] = []): Promise<string[]> {
    const { prisma } = await import("../db/client.js");
    const watchers = await prisma.user.findMany({
      where: {
        isWatcher: true,
        notificationsMuted: false,
        slackUserId: { not: null },
      },
      select: { slackUserId: true },
    });
    return watchers
      .map((w) => w.slackUserId!)
      .filter((id) => !excludeSlackUserIds.includes(id));
  }

  async notifyReviewersOnPRCreated(pr: PRWithReviewers): Promise<void> {
    try {
      const { blocks, text } = slackService.buildPRCreatedMessage(pr);
      const notifiedSlackIds: string[] = [];

      for (const reviewer of pr.reviewers) {
        const slackUserId = reviewer.user.slackUserId;
        if (slackUserId && !(await this.isUserMuted(slackUserId))) {
          await slackService.sendDM(slackUserId, blocks, text);
          notifiedSlackIds.push(slackUserId);
        }
      }

      const watchers = await this.getWatchers(notifiedSlackIds);
      for (const watcherSlackId of watchers) {
        await slackService.sendDM(watcherSlackId, blocks, text);
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify reviewers for PR ${pr.id}:`, error);
    }
  }

  async notifyAddedReviewers(pr: PRWithReviewers, reviewerUserIds: string[]): Promise<void> {
    try {
      const { blocks, text } = slackService.buildPRCreatedMessage(pr);
      const targets = pr.reviewers.filter((reviewer) => reviewerUserIds.includes(reviewer.userId));

      for (const reviewer of targets) {
        const slackUserId = reviewer.user.slackUserId;
        if (slackUserId && !(await this.isUserMuted(slackUserId))) {
          await slackService.sendDM(slackUserId, blocks, text);
        }
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify added reviewers for PR ${pr.id}:`, error);
    }
  }

  async notifyReviewersOnPRUpdated(pr: PRWithReviewers): Promise<void> {
    try {
      const reviewersWithChangesRequested = await prService.getReviewersWithStatus(
        pr.id,
        "CHANGES_REQUESTED"
      );

      if (reviewersWithChangesRequested.length === 0) return;

      const { blocks, text } = slackService.buildPRUpdatedMessage(pr);

      for (const reviewer of reviewersWithChangesRequested) {
        if (reviewer.slackUserId && !(await this.isUserMuted(reviewer.slackUserId))) {
          await slackService.sendDM(reviewer.slackUserId, blocks, text);
        }
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify reviewers on PR update ${pr.id}:`, error);
    }
  }

  async notifyAuthorOnChangesRequested(
    pr: PRWithReviewers,
    reviewerName: string
  ): Promise<void> {
    try {
      const authorSlackId = pr.author.slackUserId;
      if (!authorSlackId || (await this.isUserMuted(authorSlackId))) return;

      const { blocks, text } = slackService.buildChangesRequestedMessage(
        pr,
        reviewerName
      );

      await slackService.sendDM(authorSlackId, blocks, text);
    } catch (error) {
      console.error(`[NotificationService] Failed to notify author on changes requested for PR ${pr.id}:`, error);
    }
  }

  async notifyAuthorOnAllApproved(pr: PRWithReviewers): Promise<void> {
    try {
      const allApproved = await prService.areAllReviewersApproved(pr.id);
      if (!allApproved) return;

      const { blocks, text } = slackService.buildAllApprovedMessage(pr);
      const notifiedSlackIds: string[] = [];

      const authorSlackId = pr.author.slackUserId;
      if (authorSlackId && !(await this.isUserMuted(authorSlackId))) {
        await slackService.sendDM(authorSlackId, blocks, text);
        notifiedSlackIds.push(authorSlackId);
      }

      const watchers = await this.getWatchers(notifiedSlackIds);
      for (const watcherSlackId of watchers) {
        await slackService.sendDM(watcherSlackId, blocks, text);
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify author on all approved for PR ${pr.id}:`, error);
    }
  }

  async notifyAuthorOnComment(
    pr: PRWithReviewers,
    commenterGithubId: number,
    commenterName: string
  ): Promise<void> {
    try {
      const authorUser = await prismaUserById(pr.authorId);

      if (!authorUser || authorUser.githubId === commenterGithubId) {
        return;
      }

      const authorSlackId = pr.author.slackUserId;
      if (!authorSlackId || (await this.isUserMuted(authorSlackId))) return;

      const { blocks, text } = slackService.buildCommentAddedMessage(
        pr,
        commenterName
      );

      await slackService.sendDM(authorSlackId, blocks, text);
    } catch (error) {
      console.error(`[NotificationService] Failed to notify author on comment for PR ${pr.id}:`, error);
    }
  }

  async notifyAuthorOnBatchedComments(
    pr: PRWithReviewers,
    commenterGithubId: number,
    commenterName: string,
    commentCount: number
  ): Promise<void> {
    try {
      const authorUser = await prismaUserById(pr.authorId);

      if (!authorUser || authorUser.githubId === commenterGithubId) {
        return;
      }

      const authorSlackId = pr.author.slackUserId;
      if (!authorSlackId || (await this.isUserMuted(authorSlackId))) return;

      const { blocks, text } = slackService.buildBatchedCommentMessage(pr, commenterName, commentCount);
      await slackService.sendDM(authorSlackId, blocks, text);
    } catch (error) {
      console.error(`[NotificationService] Failed to notify author on batched comments for PR ${pr.id}:`, error);
    }
  }

  async notifyReviewersOnReReviewRequested(
    pr: PRWithReviewers,
    reviewerUserIds: string[],
    requesterName: string
  ): Promise<void> {
    try {
      const { blocks, text } = slackService.buildReReviewRequestedMessage(pr, requesterName);
      const targets = pr.reviewers.filter((reviewer) => reviewerUserIds.includes(reviewer.userId));

      for (const reviewer of targets) {
        const slackUserId = reviewer.user.slackUserId;
        if (slackUserId && !(await this.isUserMuted(slackUserId))) {
          await slackService.sendDM(slackUserId, blocks, text);
        }
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify reviewers on re-review request for PR ${pr.id}:`, error);
    }
  }

  async notifyAuthorOnReReviewed(
    pr: PRWithReviewers,
    reviewerName: string
  ): Promise<void> {
    try {
      const authorSlackId = pr.author.slackUserId;
      if (!authorSlackId || (await this.isUserMuted(authorSlackId))) return;

      const { blocks, text } = slackService.buildReReviewedMessage(pr, reviewerName);

      await slackService.sendDM(authorSlackId, blocks, text);
    } catch (error) {
      console.error(`[NotificationService] Failed to notify author on re-reviewed for PR ${pr.id}:`, error);
    }
  }

  async notifyReviewersOnCommitReviewRequested(
    pr: PRWithReviewers,
    reviewerUserIds: string[],
    requesterName: string,
    commits: SlackCommitLine[],
    link: string
  ): Promise<void> {
    try {
      const targets = pr.reviewers.filter((reviewer) => reviewerUserIds.includes(reviewer.userId));

      for (const reviewer of targets) {
        const slackUserId = reviewer.user.slackUserId;
        if (!slackUserId || (await this.isUserMuted(slackUserId))) continue;

        const pendingTotal = await commitService.pendingCount(pr.id, reviewer.userId);
        const { blocks, text } = slackService.buildCommitReviewRequestedMessage(
          pr,
          requesterName,
          commits,
          link,
          pendingTotal
        );
        await slackService.sendDM(slackUserId, blocks, text);
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify reviewers on commit review request for PR ${pr.id}:`, error);
    }
  }

  async notifyReviewersOnRequestExtended(
    pr: PRWithReviewers,
    extended: { reviewerId: string; added: number }[]
  ): Promise<void> {
    try {
      for (const { reviewerId, added } of extended) {
        const reviewer = pr.reviewers.find((candidate) => candidate.userId === reviewerId);
        const slackUserId = reviewer?.user.slackUserId;
        if (!slackUserId || (await this.isUserMuted(slackUserId))) continue;

        const pending = await commitService.pendingSpan(pr.id, reviewerId);
        if (pending.link === null) continue;

        const { blocks, text } = slackService.buildCommitReviewExtendedMessage(
          pr,
          added,
          pending.commits.map((commit) => ({ hash: commit.hash, message: commit.message })),
          pending.link
        );
        await slackService.sendDM(slackUserId, blocks, text);
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify reviewers on extended request for PR ${pr.id}:`, error);
    }
  }

  async notifyAuthorOnCommitsReviewed(
    pr: PRWithReviewers,
    reviewerName: string,
    reviewed: number,
    remaining: number
  ): Promise<void> {
    try {
      const authorSlackId = pr.author.slackUserId;
      if (!authorSlackId || (await this.isUserMuted(authorSlackId))) return;

      const { blocks, text } = slackService.buildCommitsReviewedMessage(pr, reviewerName, reviewed, remaining);

      await slackService.sendDM(authorSlackId, blocks, text);
    } catch (error) {
      console.error(`[NotificationService] Failed to notify author on commits reviewed for PR ${pr.id}:`, error);
    }
  }

  async notifyOnHurry(
    pr: PRWithReviewers,
    target: HurryTarget,
    targetIds: string[],
    hurrierName: string,
    hurryCount: number
  ): Promise<void> {
    try {
      const slackIds =
        target === "AUTHOR"
          ? [pr.author.slackUserId]
          : pr.reviewers
              .filter((reviewer) => targetIds.includes(reviewer.userId))
              .map((reviewer) => reviewer.user.slackUserId);

      const { blocks, text } = slackService.buildHurryMessage(pr, target, hurrierName, hurryCount);

      for (const slackId of slackIds) {
        if (slackId && !(await this.isUserMuted(slackId))) {
          await slackService.sendDM(slackId, blocks, text);
        }
      }
    } catch (error) {
      console.error(`[NotificationService] Failed to notify on hurry for PR ${pr.id}:`, error);
    }
  }

  async notifyAuthorOnAiReviewFinished(
    pr: PRWithReviewers,
    outcome: AiReviewOutcome
  ): Promise<void> {
    try {
      const authorSlackId = pr.author.slackUserId;
      if (!authorSlackId || (await this.isUserMuted(authorSlackId))) return;

      const { blocks, text } = slackService.buildAiReviewFinishedMessage(pr, outcome);

      await slackService.sendDM(authorSlackId, blocks, text);
    } catch (error) {
      console.error(`[NotificationService] Failed to notify author on AI review for PR ${pr.id}:`, error);
    }
  }

  async nudgeReviewers(pr: PRWithReviewers): Promise<number> {
    try {
      const pendingReviewers = await prService.getReviewersWithStatus(
        pr.id,
        "PENDING"
      );

      const { blocks, text } = slackService.buildNudgeMessage(pr);
      let notifiedCount = 0;

      for (const reviewer of pendingReviewers) {
        if (reviewer.slackUserId && !(await this.isUserMuted(reviewer.slackUserId))) {
          await slackService.sendDM(reviewer.slackUserId, blocks, text);
          notifiedCount++;
        }
      }

      return notifiedCount;
    } catch (error) {
      console.error(`[NotificationService] Failed to nudge reviewers for PR ${pr.id}:`, error);
      return 0;
    }
  }
}

async function prismaUserById(id: string) {
  const { prisma } = await import("../db/client.js");
  return prisma.user.findUnique({ where: { id } });
}

export const notificationService = new NotificationService();
