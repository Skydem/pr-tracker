import { describe, it, expect, vi, beforeEach } from "vitest";
import type { App } from "@slack/bolt";

vi.mock("../src/services/user.service.js", () => ({
  userService: { getUserBySlackId: vi.fn() },
}));

vi.mock("../src/services/pr.service.js", () => ({
  prService: { getPRWithReviewers: vi.fn() },
}));

vi.mock("../src/services/commit.service.js", () => ({
  commitService: { resolveLink: vi.fn(), activeCommits: vi.fn() },
}));

vi.mock("../src/services/commit-review.flow.js", () => ({
  requestCommitReview: vi.fn(),
  describeLinkFailure: vi.fn().mockReturnValue("link problem"),
}));

import { userService } from "../src/services/user.service.js";
import { prService } from "../src/services/pr.service.js";
import { commitService } from "../src/services/commit.service.js";
import { requestCommitReview } from "../src/services/commit-review.flow.js";
import {
  registerReviewCommand,
  COMMIT_REVIEW_SUBMIT_ACTION,
  COMMIT_REVIEW_REVIEWERS_ACTION,
} from "../src/commands/review.command.js";

type Handler = (args: Record<string, unknown>) => Promise<void>;

const LINK = "https://bitbucket.org/shiplink/shiplink/pull-requests/2088/diff/cccc3333cccc..aaaa1111aaaa";
const author = { id: "u-author", displayName: "Tomasz Torbus" };
const pullRequest = { id: "pr-1", bitbucketId: 2088, title: "Source tabs", authorId: "u-author" };
const commits = [
  { hash: "bbbb2222bbbb2222", message: "[SHIP-467] fixes after review\n" },
  { hash: "cccc3333cccc3333", message: "[SHIP-467] more fixes\n" },
];
const allCommits = [
  { hash: "aaaa1111aaaa1111", message: "[SHIP-467] source tabs\n" },
  ...commits,
  { hash: "dddd4444dddd4444", message: "[SHIP-467] pushed after the link was copied\n" },
];
const prWithReviewers = {
  ...pullRequest,
  url: "https://bitbucket.org/shiplink/shiplink/pull-requests/2088",
  reviewers: [
    { userId: "u-marek", user: { displayName: "Marek Miernik", slackUserId: "U2" } },
    { userId: "u-anna", user: { displayName: "Anna Kowalska", slackUserId: "U3" } },
  ],
};

function fakeApp() {
  let command: Handler | null = null;
  const actions = new Map<string, Handler>();
  const app = {
    command: (_name: string, handler: Handler) => {
      command = handler;
    },
    action: (id: string, handler: Handler) => {
      actions.set(id, handler);
    },
  } as unknown as App;
  registerReviewCommand(app);
  return { runCommand: (args: Record<string, unknown>) => command!(args), actions };
}

describe("/pr review", () => {
  beforeEach(() => {
    vi.mocked(userService.getUserBySlackId).mockResolvedValue(author as never);
    vi.mocked(prService.getPRWithReviewers).mockResolvedValue(prWithReviewers as never);
    vi.mocked(commitService.resolveLink).mockResolvedValue({ ok: true, pullRequest, commits } as never);
    vi.mocked(commitService.activeCommits).mockResolvedValue(allCommits as never);
  });

  it("shows the author a private reviewer picker for everything from the link's first commit to the latest", async () => {
    const { runCommand } = fakeApp();
    const respond = vi.fn();

    await runCommand({ command: { text: `review ${LINK}`, user_id: "U1" }, ack: vi.fn(), respond });

    const message = respond.mock.calls[0]![0];
    expect(message.response_type).toBe("ephemeral");
    expect(message.blocks[0].text.text).toContain("Request re-review of 3 commits");
    expect(message.blocks[0].text.text).toContain("From `bbbb222` to the latest");
    expect(message.blocks[0].text.text).toContain("`dddd444` [SHIP-467] pushed after the link was copied");
    expect(message.blocks[0].text.text).not.toContain("aaaa111");
    const picker = message.blocks[2].elements[0];
    expect(picker.type).toBe("checkboxes");
    expect(picker.options.map((option: { value: string }) => option.value)).toEqual(["u-marek", "u-anna"]);
    expect(JSON.parse(message.blocks[3].elements[0].value)).toEqual({ pullRequestId: "pr-1", link: LINK });
  });

  it("refuses someone who is not the author", async () => {
    vi.mocked(userService.getUserBySlackId).mockResolvedValue({ id: "u-marek", displayName: "Marek" } as never);
    const { runCommand } = fakeApp();
    const respond = vi.fn();

    await runCommand({ command: { text: `review ${LINK}`, user_id: "U2" }, ack: vi.fn(), respond });

    expect(respond.mock.calls[0]![0].text).toContain("Only the author");
  });

  it("picks the author's own PR when a commit is in several", async () => {
    vi.mocked(commitService.resolveLink)
      .mockResolvedValueOnce({
        ok: false,
        reason: "AMBIGUOUS",
        candidates: [
          { id: "pr-9", bitbucketId: 2090, title: "Release", repositorySlug: "Shiplink", authorId: "u-other" },
          { id: "pr-1", bitbucketId: 2088, title: "Source tabs", repositorySlug: "Shiplink", authorId: "u-author" },
        ],
      } as never)
      .mockResolvedValueOnce({ ok: true, pullRequest, commits } as never);
    const { runCommand } = fakeApp();

    await runCommand({ command: { text: "review https://bitbucket.org/shiplink/shiplink/commits/cccc3333", user_id: "U1" }, ack: vi.fn(), respond: vi.fn() });

    expect(vi.mocked(commitService.resolveLink).mock.calls[1]![1]).toBe("pr-1");
  });

  it("requests from the link's first commit onward from the reviewers ticked in the picker", async () => {
    vi.mocked(requestCommitReview).mockResolvedValue({
      ok: true,
      requestedIds: ["u-marek"],
      commits,
      link: LINK,
    } as never);
    const { actions } = fakeApp();
    const respond = vi.fn();

    await actions.get(COMMIT_REVIEW_SUBMIT_ACTION)!({
      ack: vi.fn(),
      respond,
      action: { value: JSON.stringify({ pullRequestId: "pr-1", link: LINK }) },
      body: {
        user: { id: "U1" },
        state: {
          values: {
            commit_review_picker: {
              [COMMIT_REVIEW_REVIEWERS_ACTION]: { selected_options: [{ value: "u-marek" }] },
            },
          },
        },
      },
    });

    expect(requestCommitReview).toHaveBeenCalledWith(
      "pr-1",
      { userId: "u-author", displayName: "Tomasz Torbus" },
      ["u-marek"],
      "bbbb2222bbbb2222"
    );
    expect(respond.mock.calls[0]![0]).toMatchObject({ replace_original: true });
    expect(respond.mock.calls[0]![0].text).toContain("Asked Marek Miernik to review 2 commits");
  });

  it("asks for a reviewer instead of submitting an empty selection", async () => {
    const { actions } = fakeApp();
    const respond = vi.fn();

    await actions.get(COMMIT_REVIEW_SUBMIT_ACTION)!({
      ack: vi.fn(),
      respond,
      action: { value: JSON.stringify({ pullRequestId: "pr-1", link: LINK }) },
      body: { user: { id: "U1" }, state: { values: {} } },
    });

    expect(requestCommitReview).not.toHaveBeenCalled();
    expect(respond.mock.calls[0]![0].text).toContain("Select at least one reviewer");
  });
});
