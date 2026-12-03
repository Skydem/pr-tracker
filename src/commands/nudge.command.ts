import type { App } from "@slack/bolt";
import { prService } from "../services/pr.service.js";
import { userService } from "../services/user.service.js";
import { notificationService } from "../services/notification.service.js";
import { parsePRIdentifier } from "../utils/pr-identifier.js";

export function registerNudgeCommand(app: App): void {
  app.command("/pr", async ({ command, ack, respond }) => {
    const args = command.text.trim().split(/\s+/);
    const subcommand = args[0]?.toLowerCase();

    if (subcommand !== "nudge") return;

    await ack();

    const user = await userService.getUserBySlackId(command.user_id);

    if (!user) {
      await respond({
        response_type: "ephemeral",
        text: "You haven't been matched to a GitHub account yet. Ask an admin to run `/pr admin link-github <your-github-login> @you`.",
      });
      return;
    }

    const prIdentifier = args[1];

    if (!prIdentifier) {
      await respond({
        response_type: "ephemeral",
        text: "Usage: `/pr nudge <owner/repo/pr-number>`",
      });
      return;
    }

    const parseResult = parsePRIdentifier(prIdentifier);
    if (!parseResult.success) {
      await respond({
        response_type: "ephemeral",
        text: parseResult.error,
      });
      return;
    }

    const { workspaceSlug, repositorySlug, prId } = parseResult.data;
    const pr = await prService.getPRByNumber(prId, repositorySlug, workspaceSlug);

    if (!pr) {
      await respond({
        response_type: "ephemeral",
        text: `PR not found: ${prIdentifier}`,
      });
      return;
    }

    const notifiedCount = await notificationService.nudgeReviewers(pr);

    if (notifiedCount === 0) {
      await respond({
        response_type: "ephemeral",
        text: "No pending reviewers with linked Slack accounts to nudge.",
      });
      return;
    }

    await respond({
      response_type: "ephemeral",
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `:bell: Sent review reminders to *${notifiedCount}* reviewer(s) for "${pr.title}"`,
          },
        },
      ],
      text: `Nudged ${notifiedCount} reviewers`,
    });
  });
}
