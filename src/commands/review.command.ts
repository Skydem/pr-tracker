import type { App, BlockAction } from "@slack/bolt";
import type { KnownBlock } from "@slack/types";
import { userService } from "../services/user.service.js";
import { prService } from "../services/pr.service.js";
import { commitService } from "../services/commit.service.js";
import { describeLinkFailure, requestCommitReview } from "../services/commit-review.flow.js";
import { firstLine } from "../utils/commit-links.js";

export const COMMIT_REVIEW_REVIEWERS_ACTION = "commit_review_reviewers";
export const COMMIT_REVIEW_SUBMIT_ACTION = "commit_review_submit";
export const COMMIT_REVIEW_CANCEL_ACTION = "commit_review_cancel";

const CHECKBOX_OPTION_LIMIT = 10;
const LISTED_COMMIT_LIMIT = 8;
const SUMMARY_CHARS = 80;

const NOT_LINKED_MESSAGE =
  "You haven't been matched to a GitHub account yet. Ask an admin to run `/pr admin link-github <your-github-login> @you`.";

interface SubmitValue {
  pullRequestId: string;
  link: string;
}

export function registerReviewCommand(app: App): void {
  app.command("/pr", async ({ command, ack, respond }) => {
    const args = command.text.trim().split(/\s+/);
    const subcommand = args[0]?.toLowerCase();

    if (subcommand !== "review") return;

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
        text: "Usage: `/pr review <github commit or PR commit-range link> [pr-number]`",
      });
      return;
    }

    let resolution = await commitService.resolveLink(link);

    if (!resolution.ok && resolution.reason === "AMBIGUOUS") {
      const chosenNumber = args[2] ? Number.parseInt(args[2].replace(/^#/, ""), 10) : NaN;
      const own = resolution.candidates.filter((candidate) => candidate.authorId === user.id);
      const chosen =
        resolution.candidates.find((candidate) => candidate.bitbucketId === chosenNumber) ??
        (own.length === 1 ? own[0] : undefined);
      if (chosen) resolution = await commitService.resolveLink(link, chosen.id);
    }

    if (!resolution.ok) {
      const hint =
        resolution.reason === "AMBIGUOUS"
          ? ` Add the PR number to pick one, e.g. \`/pr review ${link} ${resolution.candidates[0]!.bitbucketId}\`.`
          : "";
      await respond({ response_type: "ephemeral", text: `${describeLinkFailure(resolution)}${hint}` });
      return;
    }

    if (resolution.pullRequest.authorId !== user.id) {
      await respond({
        response_type: "ephemeral",
        text: `Only the author of #${resolution.pullRequest.bitbucketId} can request a re-review of its commits.`,
      });
      return;
    }

    const pr = await prService.getPRWithReviewers(resolution.pullRequest.id);
    if (pr.reviewers.length === 0) {
      await respond({
        response_type: "ephemeral",
        text: `#${pr.bitbucketId} has no reviewers yet. Request them on GitHub first.`,
      });
      return;
    }

    const activeCommits = await commitService.activeCommits(pr.id);
    const startIndex = activeCommits.findIndex((commit) => commit.hash === resolution.commits[0]!.hash);
    const commits = startIndex === -1 ? resolution.commits : activeCommits.slice(startIndex);
    const noun = commits.length === 1 ? "commit" : "commits";
    const listed = commits
      .slice(-LISTED_COMMIT_LIMIT)
      .map((commit) => `• \`${commit.hash.slice(0, 7)}\` ${truncate(escapeMrkdwn(firstLine(commit.message)), SUMMARY_CHARS)}`);
    const hidden = commits.length - listed.length;

    const reviewerOptions = pr.reviewers.map((reviewer) => ({
      text: { type: "plain_text", text: reviewer.user.displayName },
      value: reviewer.userId,
    }));

    const picker =
      reviewerOptions.length <= CHECKBOX_OPTION_LIMIT
        ? { type: "checkboxes", action_id: COMMIT_REVIEW_REVIEWERS_ACTION, options: reviewerOptions }
        : {
            type: "multi_static_select",
            action_id: COMMIT_REVIEW_REVIEWERS_ACTION,
            placeholder: { type: "plain_text", text: "Pick reviewers" },
            options: reviewerOptions,
          };

    const submitValue: SubmitValue = { pullRequestId: pr.id, link };

    const blocks = [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Request re-review of ${commits.length} ${noun}* on <${pr.url}|#${pr.bitbucketId} ${escapeMrkdwn(pr.title)}>\nFrom \`${commits[0]!.hash.slice(0, 7)}\` to the latest. Commits pushed later join the request until it is reviewed.\n${[
            ...(hidden > 0 ? [`_…and ${hidden} older_`] : []),
            ...listed,
          ].join("\n")}`,
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: "*Who should look at them?*" },
      },
      {
        type: "actions",
        block_id: "commit_review_picker",
        elements: [picker],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: `Request review of ${commits.length} ${noun}` },
            style: "primary",
            action_id: COMMIT_REVIEW_SUBMIT_ACTION,
            value: JSON.stringify(submitValue),
          },
          {
            type: "button",
            text: { type: "plain_text", text: "Cancel" },
            action_id: COMMIT_REVIEW_CANCEL_ACTION,
          },
        ],
      },
    ];

    await respond({
      response_type: "ephemeral",
      blocks: blocks as unknown as KnownBlock[],
      text: `Request re-review of ${commits.length} ${noun} on #${pr.bitbucketId}`,
    });
  });

  app.action(COMMIT_REVIEW_REVIEWERS_ACTION, async ({ ack }) => {
    await ack();
  });

  app.action(COMMIT_REVIEW_CANCEL_ACTION, async ({ ack, respond }) => {
    await ack();
    await respond({ delete_original: true });
  });

  app.action(COMMIT_REVIEW_SUBMIT_ACTION, async ({ ack, body, action, respond }) => {
    await ack();

    const submitValue = parseSubmitValue("value" in action ? action.value : undefined);
    const user = await userService.getUserBySlackId(body.user.id);

    if (!user || submitValue === null) {
      await respond({ response_type: "ephemeral", replace_original: false, text: NOT_LINKED_MESSAGE });
      return;
    }

    const reviewerIds = selectedReviewerIds(body as BlockAction);
    if (reviewerIds.length === 0) {
      await respond({
        response_type: "ephemeral",
        replace_original: false,
        text: "Select at least one reviewer, then press the button again.",
      });
      return;
    }

    const resolution = await commitService.resolveLink(submitValue.link, submitValue.pullRequestId);
    if (!resolution.ok || resolution.pullRequest.id !== submitValue.pullRequestId) {
      await respond({
        replace_original: true,
        text: "Those commits are no longer part of the pull request (rebased or merged?). Run `/pr review` again with a fresh link.",
      });
      return;
    }

    const result = await requestCommitReview(
      submitValue.pullRequestId,
      { userId: user.id, displayName: user.displayName },
      reviewerIds,
      resolution.commits[0]!.hash
    );

    if (!result.ok) {
      const text =
        result.reason === "NOT_AUTHOR"
          ? "Only the author can request a re-review of these commits."
          : result.reason === "NO_REVIEWERS_SELECTED"
            ? "None of the selected people are reviewers on that pull request anymore."
            : result.reason === "COMMIT_NOT_FOUND"
              ? "Those commits are no longer part of the pull request."
              : "That pull request is no longer open.";
      await respond({ replace_original: true, text });
      return;
    }

    const pr = await prService.getPRWithReviewers(submitValue.pullRequestId);
    const names = pr.reviewers
      .filter((reviewer) => result.requestedIds.includes(reviewer.userId))
      .map((reviewer) => reviewer.user.displayName);
    const noun = result.commits.length === 1 ? "commit" : "commits";

    await respond({
      replace_original: true,
      text: `:white_check_mark: Asked ${names.join(", ")} to review ${result.commits.length} ${noun} on #${pr.bitbucketId} "${pr.title}". Link to share: ${result.link}`,
    });
  });
}

function parseSubmitValue(raw: string | undefined): SubmitValue | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SubmitValue>;
    return typeof parsed.pullRequestId === "string" && typeof parsed.link === "string"
      ? { pullRequestId: parsed.pullRequestId, link: parsed.link }
      : null;
  } catch {
    return null;
  }
}

function selectedReviewerIds(body: BlockAction): string[] {
  const values = body.state?.values ?? {};
  return Object.values(values).flatMap((block) => {
    const picker = block[COMMIT_REVIEW_REVIEWERS_ACTION];
    return picker?.selected_options?.map((option) => option.value).filter((value): value is string => !!value) ?? [];
  });
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function escapeMrkdwn(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
