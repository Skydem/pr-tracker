import type { App } from "@slack/bolt";
import { userService } from "../services/user.service.js";
import { MARK_COMMITS_REVIEWED_ACTION } from "../services/slack.service.js";
import {
  describeLinkFailure,
  markAllPendingReviewed,
  markLinkReviewed,
} from "../services/commit-review.flow.js";

const NOT_LINKED_MESSAGE =
  "You haven't been matched to a GitHub account yet. Ask an admin to run `/pr admin link-github <your-github-login> @you`.";

export function registerReviewedCommand(app: App): void {
  app.command("/pr", async ({ command, ack, respond }) => {
    const args = command.text.trim().split(/\s+/);
    const subcommand = args[0]?.toLowerCase();

    if (subcommand !== "reviewed") return;

    await ack();

    const user = await userService.getUserBySlackId(command.user_id);
    if (!user) {
      await respond({ response_type: "ephemeral", text: NOT_LINKED_MESSAGE });
      return;
    }

    const link = args[1];
    if (!link) {
      await respond({
        response_type: "ephemeral",
        text: "Usage: `/pr reviewed <github commit or PR commit-range link> [pr-number]`",
      });
      return;
    }

    const reviewer = { userId: user.id, displayName: user.displayName };
    let result = await markLinkReviewed(reviewer, link);

    const chosenNumber = args[2] ? Number.parseInt(args[2].replace(/^#/, ""), 10) : NaN;
    if (!result.ok && result.reason === "AMBIGUOUS" && Number.isFinite(chosenNumber)) {
      const chosen = result.candidates.find((candidate) => candidate.bitbucketId === chosenNumber);
      if (chosen) result = await markLinkReviewed(reviewer, link, chosen.id);
    }

    if (!result.ok) {
      const hint =
        result.reason === "AMBIGUOUS"
          ? ` Add the PR number to pick one, e.g. \`/pr reviewed ${link} ${result.candidates[0]!.bitbucketId}\`.`
          : "";
      await respond({ response_type: "ephemeral", text: `${describeLinkFailure(result)}${hint}` });
      return;
    }

    const noun = result.reviewed === 1 ? "commit" : "commits";
    const remaining =
      result.remaining === 0
        ? "Nothing requested from you is left on it."
        : `${result.remaining} requested commit${result.remaining === 1 ? "" : "s"} still waiting on you.`;

    await respond({
      response_type: "ephemeral",
      text: `:white_check_mark: Marked ${result.reviewed} ${noun} on #${result.pullRequest.bitbucketId} "${result.pullRequest.title}" as reviewed. ${remaining}`,
    });
  });

  app.action(MARK_COMMITS_REVIEWED_ACTION, async ({ ack, body, action, respond }) => {
    await ack();

    const pullRequestId = "value" in action && typeof action.value === "string" ? action.value : null;
    const user = await userService.getUserBySlackId(body.user.id);

    if (!user || pullRequestId === null) {
      await respond({ response_type: "ephemeral", replace_original: false, text: NOT_LINKED_MESSAGE });
      return;
    }

    const result = await markAllPendingReviewed(pullRequestId, {
      userId: user.id,
      displayName: user.displayName,
    });

    if (!result.ok) {
      const text =
        result.reason === "NOT_AWAITING_RE_REVIEW"
          ? "Nothing is waiting on your review there anymore."
          : result.reason === "NOT_REVIEWER"
            ? "You are not a reviewer on that pull request anymore."
            : "That pull request is no longer open.";
      await respond({ response_type: "ephemeral", replace_original: false, text });
      return;
    }

    await respond({
      response_type: "ephemeral",
      replace_original: false,
      text:
        result.reviewedCommits > 0
          ? `:white_check_mark: Marked ${result.reviewedCommits} commit${result.reviewedCommits === 1 ? "" : "s"} as reviewed. The author has been told.`
          : ":white_check_mark: Marked as re-reviewed. The author has been told.",
    });
  });
}
