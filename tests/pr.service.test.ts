import { describe, it, expect, vi, beforeEach } from "vitest";
import { prisma } from "../src/db/client.js";
import { PRService } from "../src/services/pr.service.js";
import type { IncomingPullRequest } from "../src/types/github.types.js";

vi.mock("../src/services/user.service.js", () => ({
  userService: {
    findOrCreateGithubUser: vi.fn(),
    getUserByGithubId: vi.fn(),
  },
}));

import { userService } from "../src/services/user.service.js";

describe("PRService", () => {
  let prService: PRService;

  const mockUser = {
    id: "user-1",
    bitbucketUuid: "bb-uuid-1",
    bitbucketEmail: "test@example.com",
    slackUserId: "slack-1",
    displayName: "Test Author",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockPR: IncomingPullRequest = {
    number: 123,
    owner: "workspace",
    repo: "test-repo",
    title: "Test PR",
    state: "OPEN",
    isDraft: false,
    sourceBranch: "feature-branch",
    destBranch: "main",
    headSha: "aaaa1111",
    url: "https://github.com/workspace/test-repo/pull/123",
    author: { id: 1, login: "testauthor" },
    assignees: [],
    reviewers: [{ id: 2, login: "reviewer1" }],
  };

  beforeEach(() => {
    prService = new PRService();
    vi.clearAllMocks();
  });

  describe("createOrUpdatePR", () => {
    it("should create a new PR when it does not exist", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue(mockUser);
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(null);

      const createdPR = {
        id: "pr-1",
        bitbucketId: 123,
        repositorySlug: "test-repo",
        workspaceSlug: "workspace",
        title: "Test PR",
        sourceBranch: "feature-branch",
        destBranch: "main",
        state: "OPEN" as const,
        url: "https://github.com/workspace/test-repo/pull/123",
        authorId: "user-1",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.mocked(prisma.pullRequest.create).mockResolvedValue(createdPR);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);
      vi.mocked(prisma.pullRequest.findUniqueOrThrow).mockResolvedValue({
        ...createdPR,
        reviewers: [],
        author: { displayName: "Test Author", slackUserId: "slack-1" },
      } as never);

      const result = await prService.createOrUpdatePR(mockPR);

      expect(prisma.pullRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          bitbucketId: 123,
          title: "Test PR",
          sourceBranch: "feature-branch",
          destBranch: "main",
        }),
      });
      expect(result).toBeDefined();
    });

    it("should update existing PR", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue(mockUser);

      const existingPR = {
        id: "pr-1",
        bitbucketId: 123,
        repositorySlug: "test-repo",
        workspaceSlug: "workspace",
        title: "Old Title",
        sourceBranch: "feature-branch",
        destBranch: "main",
        state: "OPEN" as const,
        url: null,
        authorId: "user-1",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(existingPR);
      vi.mocked(prisma.pullRequest.update).mockResolvedValue({
        ...existingPR,
        title: "Test PR",
      });
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);
      vi.mocked(prisma.pullRequest.findUniqueOrThrow).mockResolvedValue({
        ...existingPR,
        title: "Test PR",
        reviewers: [],
        author: { displayName: "Test Author", slackUserId: "slack-1" },
      } as never);

      const result = await prService.createOrUpdatePR(mockPR);

      expect(prisma.pullRequest.update).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it("mirrors the draft flag GitHub sends", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue(mockUser);
      const existingPR = {
        id: "pr-1",
        bitbucketId: 123,
        repositorySlug: "test-repo",
        workspaceSlug: "workspace",
        title: "Test PR",
        sourceBranch: "feature-branch",
        destBranch: "main",
        sourceCommitHash: null,
        state: "OPEN" as const,
        isDraft: true,
        url: null,
        authorId: "user-1",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(existingPR);
      vi.mocked(prisma.pullRequest.update).mockResolvedValue(existingPR);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);
      vi.mocked(prisma.pullRequest.findUniqueOrThrow).mockResolvedValue({
        ...existingPR,
        reviewers: [],
        author: { displayName: "Test Author", slackUserId: "slack-1" },
      } as never);

      await prService.createOrUpdatePR({ ...mockPR, isDraft: true });
      expect(vi.mocked(prisma.pullRequest.update).mock.calls[0]![0].data.isDraft).toBe(true);

      await prService.createOrUpdatePR({ ...mockPR, isDraft: false });
      expect(vi.mocked(prisma.pullRequest.update).mock.calls[1]![0].data.isDraft).toBe(false);
    });

    describe("push detection", () => {
      const existingPR = {
        id: "pr-1",
        bitbucketId: 123,
        repositorySlug: "test-repo",
        workspaceSlug: "workspace",
        title: "Test PR",
        sourceBranch: "feature-branch",
        destBranch: "main",
        sourceCommitHash: "aaaa1111",
        state: "OPEN" as const,
        url: null,
        authorId: "user-1",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const prAt = (hash: string | undefined): IncomingPullRequest => ({
        ...mockPR,
        headSha: hash ?? "",
      });

      beforeEach(() => {
        vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue(mockUser);
        vi.mocked(userService.getUserByGithubId).mockResolvedValue(mockUser);
        vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(existingPR);
        vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);
        vi.mocked(prisma.pullRequest.findUniqueOrThrow).mockResolvedValue({
          ...existingPR,
          reviewers: [],
          author: { displayName: "Test Author", slackUserId: "slack-1" },
        } as never);
      });

      it("logs a push event when the source commit changes", async () => {
        vi.mocked(prisma.pullRequest.update).mockResolvedValue({
          ...existingPR,
          sourceCommitHash: "bbbb2222",
        });

        await prService.createOrUpdatePR(prAt("bbbb2222"));

        expect(prisma.pREvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            pullRequestId: "pr-1",
            eventType: "PR_COMMITS_PUSHED",
          }),
        });
      });

      it("logs nothing when the source commit is unchanged", async () => {
        vi.mocked(prisma.pullRequest.update).mockResolvedValue(existingPR);

        await prService.createOrUpdatePR(prAt("aaaa1111"));

        expect(prisma.pREvent.create).not.toHaveBeenCalled();
      });

      it("logs nothing when the payload carries no commit", async () => {
        vi.mocked(prisma.pullRequest.update).mockResolvedValue(existingPR);

        await prService.createOrUpdatePR(prAt(undefined));

        expect(prisma.pREvent.create).not.toHaveBeenCalled();
      });

      it("does not invent a push for a PR that never had a stored commit", async () => {
        vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({
          ...existingPR,
          sourceCommitHash: null,
        });
        vi.mocked(prisma.pullRequest.update).mockResolvedValue({
          ...existingPR,
          sourceCommitHash: "bbbb2222",
        });

        await prService.createOrUpdatePR(prAt("bbbb2222"));

        expect(prisma.pREvent.create).not.toHaveBeenCalled();
      });

      it("keeps the stored commit when the payload omits one", async () => {
        vi.mocked(prisma.pullRequest.update).mockResolvedValue(existingPR);

        await prService.createOrUpdatePR(prAt(undefined));

        expect(prisma.pullRequest.update).toHaveBeenCalledWith({
          where: { id: "pr-1" },
          data: expect.objectContaining({ sourceCommitHash: "aaaa1111" }),
        });
      });
    });
  });

  describe("reviewers", () => {
    const storedPR = {
      id: "pr-1",
      provider: "GITHUB" as const,
      bitbucketId: 123,
      repositorySlug: "test-repo",
      workspaceSlug: "workspace",
      title: "Test PR",
      sourceBranch: "feature-branch",
      destBranch: "main",
      sourceCommitHash: "aaaa1111",
      state: "OPEN" as const,
      isDraft: false,
      url: null,
      authorId: "user-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    beforeEach(() => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(storedPR as never);
      vi.mocked(prisma.pullRequest.update).mockResolvedValue(storedPR as never);
      vi.mocked(prisma.pullRequest.findUniqueOrThrow).mockResolvedValue({
        ...storedPR,
        reviewers: [],
        author: { displayName: "Test Author", slackUserId: "slack-1" },
      } as never);
    });

    it("keeps reviewers who already reviewed even though GitHub drops them from requested_reviewers", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue(mockUser as never);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([
        { id: "r1", pullRequestId: "pr-1", userId: "user-approver", status: "APPROVED", updatedAt: new Date() },
      ]);

      await prService.createOrUpdatePR({ ...mockPR, reviewers: [] });

      expect(prisma.pRReviewer.deleteMany).not.toHaveBeenCalled();
    });

    it("adds newly requested reviewers as pending", async () => {
      vi.mocked(userService.findOrCreateGithubUser)
        .mockResolvedValueOnce(mockUser as never)
        .mockResolvedValueOnce({ ...mockUser, id: "user-2" } as never);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);

      await prService.createOrUpdatePR(mockPR);

      expect(prisma.pRReviewer.createMany).toHaveBeenCalledWith({
        data: [{ pullRequestId: "pr-1", userId: "user-2", status: "PENDING" }],
        skipDuplicates: true,
      });
    });

    it("applies imported review verdicts", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue(mockUser as never);
      vi.mocked(userService.getUserByGithubId).mockResolvedValue({ ...mockUser, id: "user-2" } as never);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);

      await prService.createOrUpdatePR({
        ...mockPR,
        reviewerVerdicts: [{ user: { id: 2, login: "reviewer1" }, status: "APPROVED" }],
      });

      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: { pullRequestId: "pr-1", userId: "user-2" },
        data: { status: "APPROVED" },
      });
    });

    it("never adds the tracker's author as a reviewer, even when GitHub requests them", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue(mockUser as never);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);

      await prService.createOrUpdatePR({ ...mockPR, reviewers: [{ id: 1, login: "testauthor" }] });

      expect(prisma.pRReviewer.createMany).not.toHaveBeenCalled();
    });

    it("makes a newly assigned person the author and drops them from the reviewers", async () => {
      const marek = { ...mockUser, id: "user-marek" };
      vi.mocked(userService.findOrCreateGithubUser).mockImplementation(
        async (user) => (user.login === "marek" ? marek : mockUser) as never
      );
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);

      await prService.createOrUpdatePR({ ...mockPR, assignees: [{ id: 9, login: "marek" }] });

      expect(prisma.pullRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ authorId: "user-marek" }) })
      );
      expect(prisma.pRReviewer.deleteMany).toHaveBeenCalledWith({ where: { pullRequestId: "pr-1", userId: "user-marek" } });
    });

    it("keeps the author while they are still among the assignees", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockImplementation(
        async (user) => (user.login === "marek" ? { ...mockUser, id: "user-marek" } : mockUser) as never
      );
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);

      await prService.createOrUpdatePR({
        ...mockPR,
        assignees: [{ id: 9, login: "marek" }, { id: 1, login: "testauthor" }],
      });

      expect(prisma.pullRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ authorId: "user-1" }) })
      );
    });

    it("leaves the author alone when nobody is assigned", async () => {
      vi.mocked(userService.findOrCreateGithubUser).mockResolvedValue({ ...mockUser, id: "user-opener" } as never);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);

      await prService.createOrUpdatePR({ ...mockPR, reviewers: [] });

      expect(prisma.pullRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ authorId: "user-1" }) })
      );
    });

    it("removes a reviewer whose request was withdrawn", async () => {
      vi.mocked(userService.getUserByGithubId).mockResolvedValue({ ...mockUser, id: "user-2" } as never);

      await prService.removeReviewer("pr-1", 2);

      expect(prisma.pRReviewer.deleteMany).toHaveBeenCalledWith({ where: { pullRequestId: "pr-1", userId: "user-2" } });
    });
  });

  describe("updateReviewerStatus", () => {
    it("should update reviewer status", async () => {
      vi.mocked(userService.getUserByGithubId).mockResolvedValue(mockUser);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValue({ count: 1 });

      await prService.updateReviewerStatus("pr-1", 1, "APPROVED");

      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: {
          pullRequestId: "pr-1",
          userId: "user-1",
        },
        data: { status: "APPROVED" },
      });
    });

    it("should do nothing if user not found", async () => {
      vi.mocked(userService.getUserByGithubId).mockResolvedValue(null);

      await prService.updateReviewerStatus("pr-1", 999, "APPROVED");

      expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("areAllReviewersApproved", () => {
    it("should return true when all reviewers approved", async () => {
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([
        { id: "r1", pullRequestId: "pr-1", userId: "u1", status: "APPROVED", updatedAt: new Date() },
        { id: "r2", pullRequestId: "pr-1", userId: "u2", status: "APPROVED", updatedAt: new Date() },
      ]);

      const result = await prService.areAllReviewersApproved("pr-1");

      expect(result).toBe(true);
    });

    it("should return false when some reviewers pending", async () => {
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([
        { id: "r1", pullRequestId: "pr-1", userId: "u1", status: "APPROVED", updatedAt: new Date() },
        { id: "r2", pullRequestId: "pr-1", userId: "u2", status: "PENDING", updatedAt: new Date() },
      ]);

      const result = await prService.areAllReviewersApproved("pr-1");

      expect(result).toBe(false);
    });

    it("should return false when no reviewers", async () => {
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([]);

      const result = await prService.areAllReviewersApproved("pr-1");

      expect(result).toBe(false);
    });
  });

  describe("getReviewersWithStatus", () => {
    it("should return reviewers with specific status", async () => {
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue([
        {
          id: "r1",
          pullRequestId: "pr-1",
          userId: "u1",
          status: "CHANGES_REQUESTED",
          updatedAt: new Date(),
          user: { id: "u1", slackUserId: "slack-1" },
        },
      ] as never);

      const result = await prService.getReviewersWithStatus(
        "pr-1",
        "CHANGES_REQUESTED"
      );

      expect(result).toHaveLength(1);
      expect(result[0].slackUserId).toBe("slack-1");
    });
  });

  describe("updatePRState", () => {
    it("should update PR state", async () => {
      vi.mocked(prisma.pullRequest.update).mockResolvedValue({} as never);

      await prService.updatePRState("pr-1", "MERGED");

      expect(prisma.pullRequest.update).toHaveBeenCalledWith({
        where: { id: "pr-1" },
        data: { state: "MERGED" },
      });
    });
  });

  describe("requestReReview", () => {
    const openPR = {
      id: "pr-1",
      authorId: "author-1",
      state: "OPEN" as const,
      reviewers: [
        { id: "r1", pullRequestId: "pr-1", userId: "reviewer-1", status: "APPROVED", updatedAt: new Date() },
        { id: "r2", pullRequestId: "pr-1", userId: "reviewer-2", status: "CHANGES_REQUESTED", updatedAt: new Date() },
      ],
    };

    it("marks the selected reviewers pending and logs an event for each", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.pREvent.create).mockResolvedValue({} as never);

      const result = await prService.requestReReview("pr-1", "author-1", ["reviewer-1"]);

      expect(result).toEqual({ ok: true, requestedIds: ["reviewer-1"] });
      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: { pullRequestId: "pr-1", userId: { in: ["reviewer-1"] } },
        data: { status: "PENDING" },
      });
      expect(prisma.pREvent.create).toHaveBeenCalledWith({
        data: {
          pullRequestId: "pr-1",
          eventType: "PR_RE_REVIEW_REQUESTED",
          actorId: "reviewer-1",
          payload: { requestedBy: "author-1" },
        },
      });
    });

    it("ignores ids that are not reviewers on the PR", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValue({ count: 2 });
      vi.mocked(prisma.pREvent.create).mockResolvedValue({} as never);

      const result = await prService.requestReReview("pr-1", "author-1", [
        "reviewer-1",
        "reviewer-2",
        "not-a-reviewer",
      ]);

      expect(result).toEqual({ ok: true, requestedIds: ["reviewer-1", "reviewer-2"] });
      expect(prisma.pREvent.create).toHaveBeenCalledTimes(2);
    });

    it("rejects when no valid reviewers were selected", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);

      const result = await prService.requestReReview("pr-1", "author-1", ["not-a-reviewer"]);

      expect(result).toEqual({ ok: false, reason: "NO_REVIEWERS_SELECTED" });
      expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
    });

    it("rejects when the requester is not the author", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);

      const result = await prService.requestReReview("pr-1", "someone-else", ["reviewer-1"]);

      expect(result).toEqual({ ok: false, reason: "NOT_AUTHOR" });
      expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
    });

    it("rejects when the PR does not exist or is not open", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(null);

      const result = await prService.requestReReview("missing-pr", "author-1", ["reviewer-1"]);

      expect(result).toEqual({ ok: false, reason: "NOT_FOUND" });

      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({
        ...openPR,
        state: "MERGED",
      } as never);

      const mergedResult = await prService.requestReReview("pr-1", "author-1", ["reviewer-1"]);

      expect(mergedResult).toEqual({ ok: false, reason: "NOT_FOUND" });
    });
  });

  describe("markReReviewed", () => {
    const prWithPendingReviewer = {
      id: "pr-1",
      state: "OPEN" as const,
      reviewers: [
        { id: "r1", pullRequestId: "pr-1", userId: "reviewer-1", status: "PENDING", updatedAt: new Date() },
      ],
      events: [
        {
          id: "e1",
          pullRequestId: "pr-1",
          eventType: "PR_APPROVED",
          actorId: "reviewer-1",
          createdAt: new Date("2026-08-19T09:00:00Z"),
        },
        {
          id: "e2",
          pullRequestId: "pr-1",
          eventType: "PR_RE_REVIEW_REQUESTED",
          actorId: "reviewer-1",
          createdAt: new Date("2026-08-20T09:00:00Z"),
        },
      ],
    };

    it("restores the reviewer's last verdict and logs a re-reviewed event", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(prWithPendingReviewer as never);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.pREvent.create).mockResolvedValue({} as never);

      const result = await prService.markReReviewed("pr-1", "reviewer-1");

      expect(result).toEqual({ ok: true });
      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: { pullRequestId: "pr-1", userId: "reviewer-1" },
        data: { status: "APPROVED" },
      });
      expect(prisma.pREvent.create).toHaveBeenCalledWith({
        data: {
          pullRequestId: "pr-1",
          eventType: "PR_RE_REVIEWED",
          actorId: "reviewer-1",
        },
      });
    });

    it("restores CHANGES_REQUESTED when that was the reviewer's last verdict", async () => {
      const prWithChangesRequestedVerdict = {
        ...prWithPendingReviewer,
        events: [
          { ...prWithPendingReviewer.events[0]!, eventType: "PR_CHANGES_REQUESTED" },
          prWithPendingReviewer.events[1]!,
        ],
      };
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(prWithChangesRequestedVerdict as never);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.pREvent.create).mockResolvedValue({} as never);

      const result = await prService.markReReviewed("pr-1", "reviewer-1");

      expect(result).toEqual({ ok: true });
      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: { pullRequestId: "pr-1", userId: "reviewer-1" },
        data: { status: "CHANGES_REQUESTED" },
      });
    });

    it("rejects when the reviewer is not pending a manual re-review request", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({
        ...prWithPendingReviewer,
        reviewers: [{ ...prWithPendingReviewer.reviewers[0]!, status: "APPROVED" }],
      } as never);

      const result = await prService.markReReviewed("pr-1", "reviewer-1");

      expect(result).toEqual({ ok: false, reason: "NOT_AWAITING_RE_REVIEW" });
      expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
    });

    it("rejects when the reviewer has no prior verdict to restore", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({
        ...prWithPendingReviewer,
        events: [],
      } as never);

      const result = await prService.markReReviewed("pr-1", "reviewer-1");

      expect(result).toEqual({ ok: false, reason: "NOT_AWAITING_RE_REVIEW" });
      expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
    });

    it("rejects when the requester is not a reviewer on the PR", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(prWithPendingReviewer as never);

      const result = await prService.markReReviewed("pr-1", "someone-else");

      expect(result).toEqual({ ok: false, reason: "NOT_REVIEWER" });
      expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
    });

    it("rejects when the PR does not exist or is not open", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(null);

      const result = await prService.markReReviewed("missing-pr", "reviewer-1");

      expect(result).toEqual({ ok: false, reason: "NOT_FOUND" });
    });
  });
});
