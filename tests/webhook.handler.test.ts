import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";
import type { Response } from "express";

vi.mock("../src/config/env.js", () => ({
  config: {
    github: { webhookSecret: "", repos: [] as string[], token: "", apiUrl: "https://api.github.com" },
  },
}));

vi.mock("../src/services/pr.service.js", () => ({
  prService: {
    createOrUpdatePR: vi.fn(),
    logEvent: vi.fn(),
    getPRByNumber: vi.fn().mockResolvedValue(null),
    updateReviewerStatus: vi.fn(),
    updatePRState: vi.fn(),
    getPRWithReviewers: vi.fn(),
    addReviewers: vi.fn().mockResolvedValue([]),
    removeReviewer: vi.fn(),
  },
}));

vi.mock("../src/services/user.service.js", () => ({
  userService: {
    findOrCreateGithubUser: vi.fn(),
    getUserByGithubId: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock("../src/services/commit.service.js", () => ({
  commitService: {
    syncCommitsSafely: vi.fn().mockResolvedValue({ created: 0, extended: [] }),
    resolvePendingOnVerdict: vi.fn(),
  },
}));

vi.mock("../src/services/notification.service.js", () => ({
  notificationService: {
    notifyReviewersOnPRCreated: vi.fn(),
    notifyReviewersOnPRUpdated: vi.fn(),
    notifyReviewersOnRequestExtended: vi.fn(),
    notifyReviewersOnReReviewRequested: vi.fn(),
    notifyAddedReviewers: vi.fn(),
    notifyAuthorOnChangesRequested: vi.fn(),
    notifyAuthorOnAllApproved: vi.fn(),
  },
}));

vi.mock("../src/services/comment-debouncer.service.js", () => ({
  commentDebouncer: { bufferComment: vi.fn() },
}));

vi.mock("../src/github/import.js", () => ({
  importPullRequest: vi.fn().mockResolvedValue(null),
}));

import { config } from "../src/config/env.js";
import { prisma } from "../src/db/client.js";
import { prService } from "../src/services/pr.service.js";
import { userService } from "../src/services/user.service.js";
import { commitService } from "../src/services/commit.service.js";
import { notificationService } from "../src/services/notification.service.js";
import { commentDebouncer } from "../src/services/comment-debouncer.service.js";
import { importPullRequest } from "../src/github/import.js";
import { clearTeamMembersCache } from "../src/github/teams.js";
import { GitHubApiError, githubApiService } from "../src/services/github-api.service.js";
import {
  createGitHubWebhookRouter,
  handleGitHubEvent,
  verifyGitHubSignature,
} from "../src/webhooks/github.handler.js";
import {
  createPullRequest,
  issueCommentEvent,
  pullRequestEvent,
  reviewCommentEvent,
  reviewEvent,
  testUsers,
} from "./fixtures/github-payloads.js";

const storedPR = {
  id: "pr-42",
  provider: "GITHUB",
  bitbucketId: 42,
  repositorySlug: "backend-api",
  workspaceSlug: "acme-corp",
  title: "Add user authentication module",
  authorId: "u-author",
  createdAt: new Date("2024-01-01T00:00:00Z"),
  reviewers: [] as { userId: string; status: string }[],
  author: { displayName: "John Developer", slackUserId: "U_JOHN" },
};

const usersByGithubId: Record<number, { id: string; displayName: string }> = {
  [testUsers.author.id]: { id: "u-author", displayName: "John Developer" },
  [testUsers.reviewer1.id]: { id: "u-sarah", displayName: "Sarah Reviewer" },
  [testUsers.reviewer2.id]: { id: "u-mike", displayName: "Mike Tech Lead" },
  [testUsers.bot.id]: { id: "u-bot", displayName: "coderabbitai[bot]" },
};

describe("GitHub webhook handler", () => {
  beforeEach(() => {
    config.github.webhookSecret = "";
    config.github.repos = [];
    vi.mocked(userService.findOrCreateGithubUser).mockImplementation(
      async (user) => ({ ...usersByGithubId[user.id]!, githubId: user.id }) as never
    );
    vi.mocked(prService.createOrUpdatePR).mockResolvedValue(storedPR as never);
    vi.mocked(prService.getPRWithReviewers).mockResolvedValue(storedPR as never);
    vi.mocked(prService.getPRByNumber).mockResolvedValue(null);
  });

  describe("signature", () => {
    const body = Buffer.from('{"zen":"Keep it logically awesome.","hook_id":1}');

    it("accepts anything while no secret is configured", () => {
      expect(verifyGitHubSignature(body, undefined)).toBe(true);
    });

    it("checks X-Hub-Signature-256 against the raw body", () => {
      config.github.webhookSecret = "s3cret";
      const good = `sha256=${crypto.createHmac("sha256", "s3cret").update(body).digest("hex")}`;

      expect(verifyGitHubSignature(body, good)).toBe(true);
      expect(verifyGitHubSignature(body, good.replace(/.$/, "0"))).toBe(false);
      expect(verifyGitHubSignature(body, undefined)).toBe(false);
      expect(verifyGitHubSignature(Buffer.from(body.toString() + " "), good)).toBe(false);
    });

    it("rejects a delivery with a bad signature with 401", async () => {
      config.github.webhookSecret = "s3cret";
      const router = createGitHubWebhookRouter();
      const layer = (router as unknown as { stack: { route: { stack: { handle: Function }[] } }[] }).stack[0]!;
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;

      await layer.route.stack[0]!.handle(
        { rawBody: body, body: JSON.parse(body.toString()), headers: { "x-hub-signature-256": "sha256=00", "x-github-event": "ping" } },
        res
      );

      expect(res.status).toHaveBeenCalledWith(401);
    });
  });

  it("answers ping without touching anything", async () => {
    await handleGitHubEvent("ping", { zen: "hi" });
    expect(prService.createOrUpdatePR).not.toHaveBeenCalled();
  });

  it("ignores repositories outside GITHUB_REPOS", async () => {
    config.github.repos = ["acme-corp/frontend"];
    await handleGitHubEvent("pull_request", pullRequestEvent("opened"));
    expect(prService.createOrUpdatePR).not.toHaveBeenCalled();
  });

  it("matches GITHUB_REPOS case-insensitively", async () => {
    config.github.repos = ["Acme-Corp/Backend-API"];
    await handleGitHubEvent("pull_request", pullRequestEvent("opened"));
    expect(prService.createOrUpdatePR).toHaveBeenCalled();
  });

  describe("pull_request", () => {
    it("opened: stores the PR, syncs commits, logs creation and notifies reviewers", async () => {
      await handleGitHubEvent("pull_request", pullRequestEvent("opened"));

      const incoming = vi.mocked(prService.createOrUpdatePR).mock.calls[0]![0];
      expect(incoming).toMatchObject({
        number: 42,
        owner: "acme-corp",
        repo: "backend-api",
        state: "OPEN",
        headSha: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
        reviewers: [testUsers.reviewer1, testUsers.reviewer2],
      });
      expect(commitService.syncCommitsSafely).toHaveBeenCalledWith("pr-42");
      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_CREATED", testUsers.author.id, expect.anything());
      expect(notificationService.notifyReviewersOnPRCreated).toHaveBeenCalled();
    });

    it("synchronize: treats it as a push and pings reviewers who asked for changes", async () => {
      await handleGitHubEvent(
        "pull_request",
        pullRequestEvent("synchronize", createPullRequest({ head: { ref: "feature/user-auth", sha: "bbbb" } }))
      );

      expect(vi.mocked(prService.createOrUpdatePR).mock.calls[0]![0].headSha).toBe("bbbb");
      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_UPDATED", testUsers.author.id);
      expect(notificationService.notifyReviewersOnPRUpdated).toHaveBeenCalled();
    });

    it("assigned / unassigned: refreshes the PR so the assignee becomes its author", async () => {
      await handleGitHubEvent("pull_request", pullRequestEvent("assigned", createPullRequest({ assignees: [testUsers.reviewer2] })));

      expect(prService.createOrUpdatePR).toHaveBeenCalledWith(expect.objectContaining({ author: testUsers.reviewer2 }));
      expect(notificationService.notifyReviewersOnPRUpdated).not.toHaveBeenCalled();

      await handleGitHubEvent("pull_request", pullRequestEvent("unassigned"));
      expect(prService.createOrUpdatePR).toHaveBeenCalledTimes(2);
    });

    it("edited: updates the PR without telling reviewers to re-review", async () => {
      await handleGitHubEvent("pull_request", pullRequestEvent("edited"));

      expect(prService.createOrUpdatePR).toHaveBeenCalled();
      expect(notificationService.notifyReviewersOnPRUpdated).not.toHaveBeenCalled();
    });

    it("notifies reviewers whose open commit request grew", async () => {
      vi.mocked(commitService.syncCommitsSafely).mockResolvedValueOnce({
        created: 1,
        extended: [{ reviewerId: "u-sarah", added: 1 }],
      });

      await handleGitHubEvent("pull_request", pullRequestEvent("synchronize"));

      expect(notificationService.notifyReviewersOnRequestExtended).toHaveBeenCalledWith(storedPR, [
        { reviewerId: "u-sarah", added: 1 },
      ]);
    });

    it("converted_to_draft and ready_for_review mirror the draft flag", async () => {
      await handleGitHubEvent("pull_request", pullRequestEvent("converted_to_draft", createPullRequest({ draft: true })));
      expect(vi.mocked(prService.createOrUpdatePR).mock.calls[0]![0].isDraft).toBe(true);
    });

    it("closed + merged: marks the PR merged", async () => {
      await handleGitHubEvent(
        "pull_request",
        pullRequestEvent("closed", createPullRequest({ state: "closed", merged: true, merged_at: "2024-01-12T00:00:00Z" }))
      );

      expect(prService.updatePRState).toHaveBeenCalledWith("pr-42", "MERGED");
      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_MERGED", testUsers.author.id);
    });

    it("closed without merge: marks the PR declined", async () => {
      await handleGitHubEvent("pull_request", pullRequestEvent("closed", createPullRequest({ state: "closed" })));

      expect(prService.updatePRState).toHaveBeenCalledWith("pr-42", "DECLINED");
      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_DECLINED", testUsers.author.id);
    });

    it("review_request_removed: drops that reviewer", async () => {
      await handleGitHubEvent(
        "pull_request",
        pullRequestEvent("review_request_removed", createPullRequest(), { requested_reviewer: testUsers.reviewer2 })
      );

      expect(prService.removeReviewer).toHaveBeenCalledWith("pr-42", testUsers.reviewer2.id);
    });

    describe("review_requested", () => {
      it("is GitHub's re-request: a reviewer who reviewed before goes back to re-review", async () => {
        vi.mocked(prService.getPRByNumber).mockResolvedValue({
          ...storedPR,
          reviewers: [{ userId: "u-sarah", status: "CHANGES_REQUESTED" }],
        } as never);

        await handleGitHubEvent(
          "pull_request",
          pullRequestEvent("review_requested", createPullRequest(), { requested_reviewer: testUsers.reviewer1 })
        );

        expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
          where: { pullRequestId: "pr-42", userId: "u-sarah" },
          data: { status: "PENDING" },
        });
        expect(prisma.pREvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ eventType: "PR_RE_REVIEW_REQUESTED", actorId: "u-sarah" }),
        });
        expect(notificationService.notifyReviewersOnReReviewRequested).toHaveBeenCalledWith(
          storedPR,
          ["u-sarah"],
          "John Developer"
        );
      });

      it("tells a reviewer added to an established PR about it", async () => {
        vi.mocked(prService.getPRByNumber).mockResolvedValue({ ...storedPR, reviewers: [] } as never);

        await handleGitHubEvent(
          "pull_request",
          pullRequestEvent("review_requested", createPullRequest(), { requested_reviewer: testUsers.reviewer2 })
        );

        expect(notificationService.notifyAddedReviewers).toHaveBeenCalledWith(storedPR, ["u-mike"]);
        expect(prisma.pREvent.create).not.toHaveBeenCalled();
      });

      it("stays quiet for the reviewers requested together with opening the PR", async () => {
        vi.mocked(prService.getPRByNumber).mockResolvedValue({ ...storedPR, createdAt: new Date(), reviewers: [] } as never);

        await handleGitHubEvent(
          "pull_request",
          pullRequestEvent("review_requested", createPullRequest(), { requested_reviewer: testUsers.reviewer2 })
        );

        expect(notificationService.notifyAddedReviewers).not.toHaveBeenCalled();
      });

      describe("for a team", () => {
        const frontend = { id: 21, name: "Frontend", slug: "frontend" };
        const backend = { id: 22, name: "Backend", slug: "backend" };
        const teamPR = (teams = [frontend], reviewers: (typeof testUsers.author)[] = []) =>
          createPullRequest({ requested_reviewers: reviewers, requested_teams: teams });
        const membersBySlug: Record<string, (typeof testUsers.author)[]> = {
          frontend: [testUsers.author, testUsers.reviewer1, testUsers.reviewer2, testUsers.bot],
          backend: [testUsers.reviewer2],
        };

        beforeEach(() => {
          clearTeamMembersCache();
          vi.mocked(githubApiService.hasCredentials).mockReturnValue(true);
          vi.mocked(githubApiService.getTeamMembers).mockImplementation(async (_org, slug) => membersBySlug[slug]!);
          vi.mocked(userService.getUserByGithubId).mockImplementation(async (id) => usersByGithubId[id] as never);
          vi.mocked(prService.addReviewers).mockResolvedValue([]);
          vi.mocked(githubApiService.getPullRequest).mockResolvedValue(teamPR());
          vi.mocked(prisma.pREvent.findFirst).mockResolvedValue(null);
        });

        it("adds its members, without bots and the opener, and tells only the new ones", async () => {
          vi.mocked(prService.getPRByNumber).mockResolvedValue(storedPR as never);
          vi.mocked(prService.addReviewers).mockResolvedValue(["u-mike"]);

          await handleGitHubEvent("pull_request", pullRequestEvent("review_requested", teamPR(), { requested_team: frontend }));

          expect(githubApiService.getTeamMembers).toHaveBeenCalledWith("acme-corp", "frontend");
          expect(prService.addReviewers).toHaveBeenCalledWith("pr-42", [testUsers.reviewer1, testUsers.reviewer2]);
          expect(notificationService.notifyAddedReviewers).toHaveBeenCalledWith(storedPR, ["u-mike"]);
          expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
        });

        it("stays quiet while the PR is being opened", async () => {
          vi.mocked(prService.getPRByNumber).mockResolvedValue({ ...storedPR, createdAt: new Date() } as never);
          vi.mocked(prService.addReviewers).mockResolvedValue(["u-mike"]);

          await handleGitHubEvent("pull_request", pullRequestEvent("review_requested", teamPR(), { requested_team: frontend }));

          expect(notificationService.notifyAddedReviewers).not.toHaveBeenCalled();
        });

        it("includes its members when the PR is opened", async () => {
          await handleGitHubEvent("pull_request", pullRequestEvent("opened", teamPR()));

          expect(prService.createOrUpdatePR).toHaveBeenCalledWith(
            expect.objectContaining({ reviewers: [testUsers.reviewer1, testUsers.reviewer2] })
          );
        });

        it("leaves adding members to the team's own event when a draft becomes ready", async () => {
          await handleGitHubEvent("pull_request", pullRequestEvent("ready_for_review", teamPR()));

          expect(prService.createOrUpdatePR).toHaveBeenCalledWith(expect.objectContaining({ reviewers: [] }));
        });

        it("keeps handling events when the token cannot read the team", async () => {
          vi.spyOn(console, "warn").mockImplementation(() => undefined);
          vi.mocked(githubApiService.getTeamMembers).mockRejectedValue(new GitHubApiError(403, "Forbidden"));

          await handleGitHubEvent("pull_request", pullRequestEvent("opened", teamPR([frontend], [testUsers.reviewer1])));
          vi.mocked(githubApiService.getPullRequest).mockResolvedValue(teamPR([]));
          await handleGitHubEvent("pull_request", pullRequestEvent("review_request_removed", teamPR([]), { requested_team: frontend }));

          expect(prService.createOrUpdatePR).toHaveBeenCalledWith(expect.objectContaining({ reviewers: [testUsers.reviewer1] }));
          expect(prService.removeReviewer).not.toHaveBeenCalled();
        });

        it("removed: drops members nobody else requested", async () => {
          vi.mocked(githubApiService.getPullRequest).mockResolvedValue(teamPR([backend]));

          await handleGitHubEvent(
            "pull_request",
            pullRequestEvent("review_request_removed", teamPR([backend]), { requested_team: frontend })
          );

          expect(vi.mocked(prService.removeReviewer).mock.calls).toEqual([["pr-42", testUsers.reviewer1.id]]);
        });

        it("removed: keeps members requested by name and those who already reviewed", async () => {
          vi.mocked(githubApiService.getPullRequest).mockResolvedValue(teamPR([], [testUsers.reviewer1]));
          vi.mocked(prService.createOrUpdatePR).mockResolvedValue({
            ...storedPR,
            reviewers: [{ userId: "u-mike", status: "APPROVED" }],
          } as never);

          await handleGitHubEvent(
            "pull_request",
            pullRequestEvent("review_request_removed", teamPR([]), { requested_team: frontend })
          );

          expect(prService.removeReviewer).not.toHaveBeenCalled();
        });

        it("removed: drops nobody when the current request state cannot be read", async () => {
          vi.spyOn(console, "warn").mockImplementation(() => undefined);
          vi.mocked(githubApiService.getPullRequest).mockRejectedValue(new Error("timeout"));

          await handleGitHubEvent("pull_request", pullRequestEvent("review_request_removed", teamPR([]), { requested_team: frontend }));

          expect(prService.removeReviewer).not.toHaveBeenCalled();
        });

        it("ignores a team request that was already withdrawn", async () => {
          vi.mocked(prService.getPRByNumber).mockResolvedValue(storedPR as never);
          vi.mocked(githubApiService.getPullRequest).mockResolvedValue(teamPR([], [testUsers.reviewer2]));

          await handleGitHubEvent("pull_request", pullRequestEvent("review_requested", teamPR(), { requested_team: frontend }));

          expect(prService.addReviewers).not.toHaveBeenCalled();
          expect(notificationService.notifyAddedReviewers).not.toHaveBeenCalled();
        });

        it("keeps a person removed by name while their team is still requested", async () => {
          await handleGitHubEvent(
            "pull_request",
            pullRequestEvent("review_request_removed", teamPR(), { requested_reviewer: testUsers.reviewer1 })
          );

          expect(prService.removeReviewer).not.toHaveBeenCalled();
        });
      });
    });
  });

  describe("pull_request_review", () => {
    it("approved: records the verdict, resolves requested commits and checks for all-approved", async () => {
      await handleGitHubEvent("pull_request_review", reviewEvent("approved", testUsers.reviewer1));

      expect(prService.addReviewers).toHaveBeenCalledWith("pr-42", [testUsers.reviewer1]);
      expect(prService.updateReviewerStatus).toHaveBeenCalledWith("pr-42", testUsers.reviewer1.id, "APPROVED");
      expect(commitService.resolvePendingOnVerdict).toHaveBeenCalledWith("pr-42", "u-sarah");
      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_APPROVED", testUsers.reviewer1.id, {
        approver: "Sarah Reviewer",
      });
      expect(notificationService.notifyAuthorOnAllApproved).toHaveBeenCalled();
    });

    it("changes_requested: records the verdict and tells the author", async () => {
      await handleGitHubEvent("pull_request_review", reviewEvent("changes_requested", testUsers.reviewer2, "Please fix"));

      expect(prService.updateReviewerStatus).toHaveBeenCalledWith("pr-42", testUsers.reviewer2.id, "CHANGES_REQUESTED");
      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_CHANGES_REQUESTED", testUsers.reviewer2.id, {
        reviewer: "Mike Tech Lead",
      });
      expect(notificationService.notifyAuthorOnChangesRequested).toHaveBeenCalledWith(storedPR, "Mike Tech Lead");
      expect(commentDebouncer.bufferComment).not.toHaveBeenCalled();
    });

    it("records a verdict from whoever opened the PR on GitHub when the tracker's author is someone else", async () => {
      vi.mocked(prService.createOrUpdatePR).mockResolvedValue({ ...storedPR, authorId: "u-mike" } as never);

      await handleGitHubEvent("pull_request_review", reviewEvent("approved", testUsers.author));

      expect(prService.updateReviewerStatus).toHaveBeenCalledWith("pr-42", testUsers.author.id, "APPROVED");
    });

    it("ignores a verdict from the tracker's author", async () => {
      vi.mocked(prService.createOrUpdatePR).mockResolvedValue({ ...storedPR, authorId: "u-sarah" } as never);

      await handleGitHubEvent("pull_request_review", reviewEvent("approved", testUsers.reviewer1));

      expect(prService.updateReviewerStatus).not.toHaveBeenCalled();
      expect(prService.logEvent).not.toHaveBeenCalled();
    });

    it("commented with a body: counts as a comment, not a verdict", async () => {
      await handleGitHubEvent("pull_request_review", reviewEvent("commented", testUsers.reviewer1, "Looks odd"));

      expect(prService.updateReviewerStatus).not.toHaveBeenCalled();
      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_COMMENT_ADDED", testUsers.reviewer1.id, {
        commenter: "Sarah Reviewer",
      });
      expect(commentDebouncer.bufferComment).toHaveBeenCalledWith(storedPR, testUsers.reviewer1.id, "Sarah Reviewer");
    });

    it("commented without a body (only inline comments): leaves it to the comment events", async () => {
      await handleGitHubEvent("pull_request_review", reviewEvent("commented", testUsers.reviewer1, ""));

      expect(commentDebouncer.bufferComment).not.toHaveBeenCalled();
    });

    it("commented by a reviewer: logs a comment review and hands the PR back to the author", async () => {
      vi.mocked(prService.createOrUpdatePR).mockResolvedValueOnce({
        ...storedPR,
        reviewers: [{ userId: "u-sarah", status: "PENDING" }],
      } as never);

      await handleGitHubEvent("pull_request_review", reviewEvent("commented", testUsers.reviewer1, ""));

      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_REVIEW_COMMENTED", testUsers.reviewer1.id, {
        reviewer: "Sarah Reviewer",
      });
      expect(commitService.resolvePendingOnVerdict).toHaveBeenCalledWith("pr-42", "u-sarah");
      expect(prService.updateReviewerStatus).toHaveBeenCalledWith("pr-42", testUsers.reviewer1.id, "CHANGES_REQUESTED");
    });

    it("commented by an approver: logs it but keeps the approval", async () => {
      vi.mocked(prService.createOrUpdatePR).mockResolvedValueOnce({
        ...storedPR,
        reviewers: [{ userId: "u-sarah", status: "APPROVED" }],
      } as never);

      await handleGitHubEvent("pull_request_review", reviewEvent("commented", testUsers.reviewer1, ""));

      expect(prService.logEvent).toHaveBeenCalledWith("pr-42", "PR_REVIEW_COMMENTED", testUsers.reviewer1.id, {
        reviewer: "Sarah Reviewer",
      });
      expect(prService.updateReviewerStatus).not.toHaveBeenCalled();
    });

    it("commented by someone who is not a reviewer (e.g. the author replying): no review logged", async () => {
      await handleGitHubEvent("pull_request_review", reviewEvent("commented", testUsers.author, ""));

      expect(prService.logEvent).not.toHaveBeenCalled();
      expect(prService.updateReviewerStatus).not.toHaveBeenCalled();
    });

    it("ignores approvals from bots", async () => {
      await handleGitHubEvent("pull_request_review", reviewEvent("approved", testUsers.bot));

      expect(prService.updateReviewerStatus).not.toHaveBeenCalled();
    });

    it("dismissed: a dismissed changes request no longer stands", async () => {
      vi.mocked(userService.getUserByGithubId).mockResolvedValueOnce({ id: "u-sarah" } as never);
      vi.mocked(prService.createOrUpdatePR).mockResolvedValueOnce({
        ...storedPR,
        reviewers: [{ userId: "u-sarah", status: "CHANGES_REQUESTED" }],
      } as never);

      await handleGitHubEvent("pull_request_review", { ...reviewEvent("changes_requested", testUsers.reviewer1), action: "dismissed" });

      expect(prService.updateReviewerStatus).toHaveBeenCalledWith("pr-42", testUsers.reviewer1.id, "PENDING");
      expect(prService.logEvent).not.toHaveBeenCalled();
    });

    it("dismissed: an approval GitHub dismissed on push still stands", async () => {
      vi.mocked(userService.getUserByGithubId).mockResolvedValueOnce({ id: "u-sarah" } as never);
      vi.mocked(prService.createOrUpdatePR).mockResolvedValueOnce({
        ...storedPR,
        reviewers: [{ userId: "u-sarah", status: "APPROVED" }],
      } as never);

      await handleGitHubEvent("pull_request_review", { ...reviewEvent("approved", testUsers.reviewer1), action: "dismissed" });

      expect(prService.updateReviewerStatus).not.toHaveBeenCalled();
      expect(prService.logEvent).not.toHaveBeenCalled();
    });
  });

  describe("comments", () => {
    it("inline review comments go through the debouncer", async () => {
      vi.mocked(prService.getPRByNumber).mockResolvedValue(storedPR as never);

      await handleGitHubEvent("pull_request_review_comment", reviewCommentEvent(testUsers.reviewer1));

      expect(commentDebouncer.bufferComment).toHaveBeenCalledWith(storedPR, testUsers.reviewer1.id, "Sarah Reviewer");
    });

    it("conversation comments on a PR go through the debouncer", async () => {
      vi.mocked(prService.getPRByNumber).mockResolvedValue(storedPR as never);

      await handleGitHubEvent("issue_comment", issueCommentEvent(testUsers.reviewer2));

      expect(prService.getPRByNumber).toHaveBeenCalledWith(42, "backend-api", "acme-corp");
      expect(commentDebouncer.bufferComment).toHaveBeenCalledWith(storedPR, testUsers.reviewer2.id, "Mike Tech Lead");
    });

    it("imports a PR the tracker has never seen when someone comments on it", async () => {
      vi.mocked(importPullRequest).mockResolvedValueOnce(storedPR as never);

      await handleGitHubEvent("issue_comment", issueCommentEvent(testUsers.reviewer2, 77));

      expect(importPullRequest).toHaveBeenCalledWith("acme-corp", "backend-api", 77);
      expect(commentDebouncer.bufferComment).toHaveBeenCalled();
    });

    it("ignores comments on plain issues", async () => {
      await handleGitHubEvent("issue_comment", issueCommentEvent(testUsers.reviewer2, 5, false));

      expect(prService.getPRByNumber).not.toHaveBeenCalled();
      expect(commentDebouncer.bufferComment).not.toHaveBeenCalled();
    });
  });
});
