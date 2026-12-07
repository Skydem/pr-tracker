import type { App } from "@slack/bolt";
import type { KnownBlock } from "@slack/types";
import type { PRWithReviewers } from "./pr.service.js";
import type { HurryTarget } from "./dashboard.service.js";

export type AiReviewOutcome = { ok: true } | { ok: false; error: string };

const AI_REVIEW_ERROR_EXCERPT_CHARS = 300;
const COMMIT_LIST_LIMIT = 8;
const COMMIT_SUMMARY_CHARS = 90;

export const MARK_COMMITS_REVIEWED_ACTION = "mark_commits_reviewed";

export interface SlackCommitLine {
  hash: string;
  message: string;
}

export class SlackService {
  private app: App | null = null;

  setApp(app: App) {
    this.app = app;
  }

  private teamId: string | null = null;

  // The workspace the bot belongs to: SLACK_TEAM_ID, or else read once from the bot token.
  async workspaceTeamId(configured: string): Promise<string | null> {
    if (configured) return configured;
    if (this.teamId !== null) return this.teamId;
    if (!this.app) return null;

    try {
      const identity = await this.app.client.auth.test();
      this.teamId = typeof identity.team_id === "string" && identity.team_id !== "" ? identity.team_id : null;
    } catch (error) {
      console.error("[SlackService] Could not read the bot's workspace:", error);
    }

    return this.teamId;
  }

  async sendDM(slackUserId: string, blocks: KnownBlock[], text: string): Promise<void> {
    if (!this.app) {
      console.error("[SlackService] Slack app not initialized");
      return;
    }

    try {
      await this.app.client.chat.postMessage({
        channel: slackUserId,
        blocks,
        text,
      });
    } catch (error) {
      console.error(`[SlackService] Failed to send DM to ${slackUserId}:`, error);
    }
  }

  buildPRCreatedMessage(pr: PRWithReviewers): { blocks: KnownBlock[]; text: string } {
    const text = `You've been added as a reviewer on "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*New PR Review Request*\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "section",
        fields: [
          {
            type: "mrkdwn",
            text: `*Author:*\n${pr.author.displayName}`,
          },
          {
            type: "mrkdwn",
            text: `*Branch:*\n${pr.sourceBranch} → ${pr.destBranch}`,
          },
          {
            type: "mrkdwn",
            text: `*Repository:*\n${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: {
              type: "plain_text",
              text: "View PR",
            },
            url: pr.url,
            action_id: "view_pr",
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildPRUpdatedMessage(pr: PRWithReviewers): { blocks: KnownBlock[]; text: string } {
    const text = `${pr.author.displayName} updated "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*PR Updated*\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `Updated by ${pr.author.displayName} • ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "The author has made changes. Please re-review.",
        },
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildChangesRequestedMessage(
    pr: PRWithReviewers,
    reviewerName: string
  ): { blocks: KnownBlock[]; text: string } {
    const text = `${reviewerName} requested changes on "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Changes Requested*\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${reviewerName} requested changes • ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildAllApprovedMessage(pr: PRWithReviewers): { blocks: KnownBlock[]; text: string } {
    const text = `All reviewers approved "${pr.title}"!`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*All Reviewers Approved!* :white_check_mark:\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${pr.workspaceSlug}/${pr.repositorySlug} • Ready to merge`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildCommentAddedMessage(
    pr: PRWithReviewers,
    commenterName: string
  ): { blocks: KnownBlock[]; text: string } {
    const text = `${commenterName} commented on "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*New Comment*\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${commenterName} left a comment • ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildBatchedCommentMessage(
    pr: PRWithReviewers,
    commenterName: string,
    commentCount: number
  ): { blocks: KnownBlock[]; text: string } {
    const text = `${commenterName} left ${commentCount} comments on "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*New Comments*\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${commenterName} left ${commentCount} comments \u00b7 ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildReReviewRequestedMessage(
    pr: PRWithReviewers,
    requesterName: string
  ): { blocks: KnownBlock[]; text: string } {
    const text = `${requesterName} asked you to re-review "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Re-review Requested*\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${requesterName} asked you to take another look • ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildAiReviewFinishedMessage(
    pr: PRWithReviewers,
    outcome: AiReviewOutcome
  ): { blocks: KnownBlock[]; text: string } {
    const text = outcome.ok
      ? `AI review posted on "${pr.title}"`
      : `AI review failed for "${pr.title}"`;
    const headline = outcome.ok
      ? `*AI review posted*\n<${pr.url}|${pr.title}>\nThe findings are in a comment on the pull request.`
      : `*AI review failed*\n<${pr.url}|${pr.title}>\nYou can retry it from the dashboard.`;
    const detail = outcome.ok
      ? `${pr.workspaceSlug}/${pr.repositorySlug}`
      : `${outcome.error.slice(0, AI_REVIEW_ERROR_EXCERPT_CHARS)} • ${pr.workspaceSlug}/${pr.repositorySlug}`;
    const blocks = [
      {
        type: "section",
        text: { type: "mrkdwn", text: headline },
      },
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: detail }],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildReReviewedMessage(
    pr: PRWithReviewers,
    reviewerName: string
  ): { blocks: KnownBlock[]; text: string } {
    const text = `${reviewerName} re-reviewed "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Re-reviewed*\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${reviewerName} took another look • ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildHurryMessage(
    pr: PRWithReviewers,
    target: HurryTarget,
    hurrierName: string,
    hurryCount: number
  ): { blocks: KnownBlock[]; text: string } {
    const sirens = ":rotating_light:".repeat(Math.min(hurryCount, 5));
    const text =
      target === "AUTHOR"
        ? `${hurrierName} is hurrying you on "${pr.title}"`
        : `${hurrierName} is hurrying you to review "${pr.title}"`;
    const heading = target === "AUTHOR" ? "Hurry up!" : "Review it already!";
    const waitingFor =
      target === "AUTHOR"
        ? `${hurrierName} is still waiting on the changes that were requested`
        : `${hurrierName} is still waiting for your review`;
    const since = target === "AUTHOR" ? "since changes were requested" : "while waiting for review";
    const tally =
      hurryCount === 1
        ? "First hurry on this one. The card on the board just got bigger."
        : `Hurried ${hurryCount} times ${since}. The card on the board keeps growing.`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${heading}* ${sirens}\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${waitingFor} • ${tally} • ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildNudgeMessage(pr: PRWithReviewers): { blocks: KnownBlock[]; text: string } {
    const text = `Reminder: Please review "${pr.title}"`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Review Reminder* :bell:\n<${pr.url}|${pr.title}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${pr.author.displayName} is waiting for your review • ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ] as const;

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildCommitReviewRequestedMessage(
    pr: PRWithReviewers,
    requesterName: string,
    commits: SlackCommitLine[],
    link: string,
    pendingTotal: number
  ): { blocks: KnownBlock[]; text: string } {
    const count = commits.length;
    const noun = count === 1 ? "commit" : "commits";
    const totalNote =
      pendingTotal > count ? ` \u2022 ${pendingTotal} commits waiting on you in total` : "";

    return this.commitReviewMessage(
      pr,
      `${requesterName} asked you to review ${count} ${noun} on "${pr.title}"`,
      `Review ${count} ${noun}, from this one to the latest`,
      `${requesterName} asked you to review these${totalNote}`,
      commits,
      link
    );
  }

  buildCommitReviewExtendedMessage(
    pr: PRWithReviewers,
    added: number,
    pendingCommits: SlackCommitLine[],
    link: string
  ): { blocks: KnownBlock[]; text: string } {
    const noun = added === 1 ? "commit" : "commits";
    const total = pendingCommits.length;

    return this.commitReviewMessage(
      pr,
      `${added} more ${noun} added to your re-review of "${pr.title}"`,
      `${added} more ${noun} added to your re-review`,
      `${pr.author.displayName} pushed after asking you to re-review \u2022 ${total} commit${total === 1 ? "" : "s"} waiting on you in total`,
      pendingCommits,
      link
    );
  }

  private commitReviewMessage(
    pr: PRWithReviewers,
    text: string,
    heading: string,
    context: string,
    commits: SlackCommitLine[],
    link: string
  ): { blocks: KnownBlock[]; text: string } {
    const listed = commits
      .slice(-COMMIT_LIST_LIMIT)
      .map((commit) => `\u2022 \`${commit.hash.slice(0, 7)}\` ${escapeMrkdwn(truncate(firstLineOf(commit.message), COMMIT_SUMMARY_CHARS))}`);
    const hidden = commits.length - listed.length;
    const commitList = [...(hidden > 0 ? [`_\u2026and ${hidden} older_`] : []), ...listed].join("\n");

    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${heading}*\n<${pr.url}|${escapeMrkdwn(pr.title)}>`,
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: commitList },
      },
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: `${context} \u2022 ${pr.workspaceSlug}/${pr.repositorySlug}` }],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: commits.length === 1 ? "Open commit" : "Open commits" },
            url: link,
            action_id: "view_pr_commits",
          },
          {
            type: "button",
            text: { type: "plain_text", text: "Mark reviewed" },
            style: "primary",
            value: pr.id,
            action_id: MARK_COMMITS_REVIEWED_ACTION,
          },
        ],
      },
    ];

    return { blocks: blocks as unknown as KnownBlock[], text };
  }

  buildCommitsReviewedMessage(
    pr: PRWithReviewers,
    reviewerName: string,
    reviewed: number,
    remaining: number
  ): { blocks: KnownBlock[]; text: string } {
    const noun = reviewed === 1 ? "commit" : "commits";
    const text = `${reviewerName} reviewed ${reviewed} ${noun} on "${pr.title}"`;
    const status =
      remaining === 0
        ? "Nothing you asked them to review is left"
        : `${remaining} requested commit${remaining === 1 ? "" : "s"} still to go`;
    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${reviewed} ${noun} reviewed*\n<${pr.url}|${escapeMrkdwn(pr.title)}>`,
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${reviewerName} \u2022 ${status} \u2022 ${pr.workspaceSlug}/${pr.repositorySlug}`,
          },
        ],
      },
    ];

    return { blocks: blocks as unknown as KnownBlock[], text };
  }
}

export const slackService = new SlackService();

function firstLineOf(message: string): string {
  return message.split("\n")[0]!.trim();
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}\u2026` : value;
}

function escapeMrkdwn(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
