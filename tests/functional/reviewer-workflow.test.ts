/**
 * Functional tests for reviewer workflows.
 * Tests reviewer status transitions, multiple reviewers, and edge cases.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { prisma } from "../../src/db/client.js";
import { PRService } from "../../src/services/pr.service.js";
import { UserService } from "../../src/services/user.service.js";
import { toIncomingPullRequest } from "../../src/github/pull-request.js";
import {
  testUsers,
  mockDbUsers,
  mockDbPRs,
  mockDbReviewers,
  createPRWithReviewers,
  createPullRequest,
} from "../fixtures/github-payloads.js";

// =============================================================================
// Mock Setup - Using actual Prisma mock from setup.ts
// =============================================================================

// The prisma mock is already set up in setup.ts
// We just need to configure the mock returns for each test

describe("Reviewer Workflow - Status Transitions", () => {
  let prService: PRService;
  let userService: UserService;

  beforeEach(() => {
    prService = new PRService();
    userService = new UserService();
    vi.clearAllMocks();
  });

  describe("updateReviewerStatus", () => {
    it("should transition reviewer from PENDING to APPROVED", async () => {
      // Setup: User exists
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(mockDbUsers.reviewer1);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValueOnce({ count: 1 });

      await prService.updateReviewerStatus(
        mockDbPRs.openPR.id,
        testUsers.reviewer1.id,
        "APPROVED"
      );

      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: {
          pullRequestId: mockDbPRs.openPR.id,
          userId: mockDbUsers.reviewer1.id,
        },
        data: { status: "APPROVED" },
      });
    });

    it("should transition reviewer from PENDING to CHANGES_REQUESTED", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(mockDbUsers.reviewer1);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValueOnce({ count: 1 });

      await prService.updateReviewerStatus(
        mockDbPRs.openPR.id,
        testUsers.reviewer1.id,
        "CHANGES_REQUESTED"
      );

      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: {
          pullRequestId: mockDbPRs.openPR.id,
          userId: mockDbUsers.reviewer1.id,
        },
        data: { status: "CHANGES_REQUESTED" },
      });
    });

    it("should transition reviewer from CHANGES_REQUESTED to APPROVED after re-review", async () => {
      // Reviewer previously requested changes, now approves
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(mockDbUsers.reviewer2);
      vi.mocked(prisma.pRReviewer.updateMany).mockResolvedValueOnce({ count: 1 });

      await prService.updateReviewerStatus(
        mockDbPRs.openPR.id,
        testUsers.reviewer2.id,
        "APPROVED"
      );

      expect(prisma.pRReviewer.updateMany).toHaveBeenCalledWith({
        where: {
          pullRequestId: mockDbPRs.openPR.id,
          userId: mockDbUsers.reviewer2.id,
        },
        data: { status: "APPROVED" },
      });
    });

    it("should handle status update for unknown user gracefully", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);

      // Should not throw
      await prService.updateReviewerStatus(
        mockDbPRs.openPR.id,
        999999,
        "APPROVED"
      );

      // Should not attempt to update
      expect(prisma.pRReviewer.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("areAllReviewersApproved", () => {
    it("should return true when all reviewers have approved", async () => {
      const allApprovedReviewers = [
        { ...mockDbReviewers.pr42Reviewer1, status: "APPROVED" as const },
        { ...mockDbReviewers.pr42Reviewer2, status: "APPROVED" as const },
        { ...mockDbReviewers.pr42Reviewer3, status: "APPROVED" as const },
      ];

      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(allApprovedReviewers);

      const result = await prService.areAllReviewersApproved(mockDbPRs.openPR.id);

      expect(result).toBe(true);
    });

    it("should return false when at least one reviewer is PENDING", async () => {
      const mixedReviewers = [
        { ...mockDbReviewers.pr42Reviewer1, status: "APPROVED" as const },
        { ...mockDbReviewers.pr42Reviewer2, status: "PENDING" as const },
        { ...mockDbReviewers.pr42Reviewer3, status: "APPROVED" as const },
      ];

      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(mixedReviewers);

      const result = await prService.areAllReviewersApproved(mockDbPRs.openPR.id);

      expect(result).toBe(false);
    });

    it("should return false when at least one reviewer has CHANGES_REQUESTED", async () => {
      const mixedReviewers = [
        { ...mockDbReviewers.pr42Reviewer1, status: "APPROVED" as const },
        { ...mockDbReviewers.pr42Reviewer2, status: "CHANGES_REQUESTED" as const },
      ];

      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(mixedReviewers);

      const result = await prService.areAllReviewersApproved(mockDbPRs.openPR.id);

      expect(result).toBe(false);
    });

    it("should return false when there are no reviewers", async () => {
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce([]);

      const result = await prService.areAllReviewersApproved(mockDbPRs.openPR.id);

      expect(result).toBe(false);
    });
  });

  describe("getReviewersWithStatus", () => {
    it("should return only reviewers with PENDING status", async () => {
      const pendingReviewers = [
        {
          ...mockDbReviewers.pr42Reviewer1,
          status: "PENDING" as const,
          user: { id: mockDbUsers.reviewer1.id, slackUserId: mockDbUsers.reviewer1.slackUserId },
        },
      ];

      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(pendingReviewers);

      const result = await prService.getReviewersWithStatus(mockDbPRs.openPR.id, "PENDING");

      expect(result).toHaveLength(1);
      expect(result[0].slackUserId).toBe(mockDbUsers.reviewer1.slackUserId);
    });

    it("should return only reviewers with CHANGES_REQUESTED status", async () => {
      const changesRequestedReviewers = [
        {
          ...mockDbReviewers.pr42Reviewer2,
          status: "CHANGES_REQUESTED" as const,
          user: { id: mockDbUsers.reviewer2.id, slackUserId: mockDbUsers.reviewer2.slackUserId },
        },
      ];

      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(changesRequestedReviewers);

      const result = await prService.getReviewersWithStatus(
        mockDbPRs.openPR.id,
        "CHANGES_REQUESTED"
      );

      expect(result).toHaveLength(1);
      expect(result[0].slackUserId).toBe(mockDbUsers.reviewer2.slackUserId);
    });

    it("should return empty array when no reviewers match status", async () => {
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce([]);

      const result = await prService.getReviewersWithStatus(mockDbPRs.openPR.id, "APPROVED");

      expect(result).toHaveLength(0);
    });

    it("should handle reviewers without Slack linked", async () => {
      const reviewerWithoutSlack = [
        {
          ...mockDbReviewers.pr42Reviewer1,
          status: "PENDING" as const,
          user: { id: "user-no-slack", slackUserId: null },
        },
      ];

      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(reviewerWithoutSlack);

      const result = await prService.getReviewersWithStatus(mockDbPRs.openPR.id, "PENDING");

      expect(result).toHaveLength(1);
      expect(result[0].slackUserId).toBeNull();
    });
  });
});

describe("Reviewer Workflow - Sync Reviewers", () => {
  let prService: PRService;

  beforeEach(() => {
    prService = new PRService();
    vi.clearAllMocks();
  });

  const finalFetch = () =>
    vi.mocked(prisma.pullRequest.findUniqueOrThrow).mockResolvedValueOnce({
      ...mockDbPRs.openPR,
      reviewers: [],
      author: { displayName: mockDbUsers.author.displayName, slackUserId: mockDbUsers.author.slackUserId },
    } as never);

  const usersByGithubId = (args: { where: { githubId?: number } }) =>
    Promise.resolve(Object.values(mockDbUsers).find((user) => user.githubId === args.where.githubId) ?? null);

  describe("createOrUpdatePR with reviewer changes", () => {
    it("should add new reviewers when GitHub requests additional reviewers", async () => {
      vi.mocked(prisma.user.findUnique).mockImplementation(usersByGithubId as never);
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValueOnce(mockDbPRs.openPR as never);
      vi.mocked(prisma.pullRequest.update).mockResolvedValueOnce(mockDbPRs.openPR as never);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce([
        { ...mockDbReviewers.pr42Reviewer1, userId: mockDbUsers.reviewer1.id },
      ]);
      vi.mocked(prisma.pRReviewer.createMany).mockResolvedValue({ count: 1 });
      finalFetch();

      await prService.createOrUpdatePR(
        toIncomingPullRequest(createPullRequest({ requested_reviewers: [testUsers.reviewer1, testUsers.reviewer2] }))
      );

      expect(prisma.pRReviewer.createMany).toHaveBeenCalledWith({
        data: [{ pullRequestId: mockDbPRs.openPR.id, userId: mockDbUsers.reviewer2.id, status: "PENDING" }],
        skipDuplicates: true,
      });
    });

    it("should keep a reviewer who left requested_reviewers by submitting a review", async () => {
      vi.mocked(prisma.user.findUnique).mockImplementation(usersByGithubId as never);
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValueOnce(mockDbPRs.openPR as never);
      vi.mocked(prisma.pullRequest.update).mockResolvedValueOnce(mockDbPRs.openPR as never);
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce([
        { ...mockDbReviewers.pr42Reviewer1, userId: mockDbUsers.reviewer1.id },
        { ...mockDbReviewers.pr42Reviewer2, userId: mockDbUsers.reviewer2.id, status: "APPROVED" as const },
      ]);
      finalFetch();

      await prService.createOrUpdatePR(
        toIncomingPullRequest(createPullRequest({ requested_reviewers: [testUsers.reviewer1] }))
      );

      expect(prisma.pRReviewer.deleteMany).not.toHaveBeenCalled();
      expect(prisma.pRReviewer.createMany).not.toHaveBeenCalled();
    });

    it("should ignore bots in requested reviewers (the author is left out against the tracker's author)", () => {
      const incoming = toIncomingPullRequest(
        createPullRequest({ requested_reviewers: [testUsers.bot, testUsers.reviewer3] })
      );

      expect(incoming.reviewers.map((user) => user.login)).toEqual([testUsers.reviewer3.login]);
    });

    it("treats the first human assignee as the author, falling back to whoever opened the PR", () => {
      const opened = toIncomingPullRequest(createPullRequest());
      expect(opened.author.login).toBe(testUsers.author.login);
      expect(opened.assignees).toEqual([]);

      const assigned = toIncomingPullRequest(
        createPullRequest({ assignees: [testUsers.bot, testUsers.reviewer2, testUsers.reviewer3] })
      );
      expect(assigned.author).toEqual(testUsers.reviewer2);
      expect(assigned.assignees).toEqual([testUsers.reviewer2, testUsers.reviewer3]);
    });

    it("should rebuild reviewers and verdicts from the reviews API on import", () => {
      const incoming = toIncomingPullRequest(createPullRequest({ requested_reviewers: [testUsers.reviewer3] }), [
        { id: 1, user: testUsers.reviewer1, state: "CHANGES_REQUESTED", submitted_at: "2024-01-11T10:00:00Z" },
        { id: 2, user: testUsers.reviewer1, state: "APPROVED", submitted_at: "2024-01-12T10:00:00Z" },
        { id: 3, user: testUsers.reviewer2, state: "COMMENTED", submitted_at: "2024-01-12T11:00:00Z" },
        { id: 4, user: testUsers.reviewer3, state: "APPROVED", submitted_at: "2024-01-11T09:00:00Z" },
      ]);

      expect(incoming.reviewers.map((user) => user.login).sort()).toEqual(
        [testUsers.reviewer1.login, testUsers.reviewer3.login].sort()
      );
      expect(incoming.reviewerVerdicts).toEqual([
        { user: testUsers.reviewer3, status: "PENDING" },
        { user: testUsers.reviewer1, status: "APPROVED" },
      ]);
    });
  });
});

describe("Reviewer Workflow - PRs Awaiting Review", () => {
  let prService: PRService;

  beforeEach(() => {
    prService = new PRService();
    vi.clearAllMocks();
  });

  it("should return PRs where user is a PENDING reviewer", async () => {
    const mockPRsAwaitingReview = [
      {
        pullRequest: {
          ...mockDbPRs.openPR,
          reviewers: [
            {
              ...mockDbReviewers.pr42Reviewer1,
              user: { displayName: mockDbUsers.reviewer1.displayName, slackUserId: mockDbUsers.reviewer1.slackUserId },
            },
          ],
          author: { displayName: mockDbUsers.author.displayName, slackUserId: mockDbUsers.author.slackUserId },
        },
      },
    ];

    vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(mockPRsAwaitingReview as never);

    const result = await prService.getPRsAwaitingReview(mockDbUsers.reviewer1.id);

    expect(result).toHaveLength(1);
    expect(result[0].title).toBe(mockDbPRs.openPR.title);
  });

  it("should not return PRs where user has already approved", async () => {
    // Query returns empty because PENDING filter excludes approved PRs
    vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce([]);

    const result = await prService.getPRsAwaitingReview(mockDbUsers.reviewer1.id);

    expect(result).toHaveLength(0);
  });

  it("should not return merged PRs even if review is pending", async () => {
    // The query filters out non-OPEN PRs, so it returns empty
    vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce([]);

    const result = await prService.getPRsAwaitingReview(mockDbUsers.reviewer1.id);

    expect(result).toHaveLength(0);
    expect(prisma.pRReviewer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          pullRequest: { state: "OPEN" },
        }),
      })
    );
  });
});

describe("Reviewer Workflow - Multiple Reviewers Scenarios", () => {
  let prService: PRService;

  beforeEach(() => {
    prService = new PRService();
    vi.clearAllMocks();
  });

  it("should track independent review statuses for each reviewer", async () => {
    // Each reviewer has their own status
    const reviewersWithMixedStatus = [
      { ...mockDbReviewers.pr42Reviewer1, status: "APPROVED" as const },
      { ...mockDbReviewers.pr42Reviewer2, status: "CHANGES_REQUESTED" as const },
      { ...mockDbReviewers.pr42Reviewer3, status: "PENDING" as const },
    ];

    vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(reviewersWithMixedStatus);

    const allApproved = await prService.areAllReviewersApproved(mockDbPRs.openPR.id);

    expect(allApproved).toBe(false);
  });

  it("should correctly identify when only one reviewer remains pending", async () => {
    // Get pending reviewers
    const pendingReviewers = [
      {
        ...mockDbReviewers.pr42Reviewer3,
        status: "PENDING" as const,
        user: { id: mockDbUsers.reviewer3.id, slackUserId: mockDbUsers.reviewer3.slackUserId },
      },
    ];

    vi.mocked(prisma.pRReviewer.findMany).mockResolvedValueOnce(pendingReviewers);

    const result = await prService.getReviewersWithStatus(mockDbPRs.openPR.id, "PENDING");

    expect(result).toHaveLength(1);
    expect(result[0].userId).toBe(mockDbUsers.reviewer3.id);
  });
});

describe("Reviewer Workflow - User Service Integration", () => {
  let userService: UserService;

  beforeEach(() => {
    userService = new UserService();
    vi.clearAllMocks();
  });

  describe("getUserByGithubId", () => {
    it("should return user when found", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(mockDbUsers.reviewer1 as never);

      const result = await userService.getUserByGithubId(testUsers.reviewer1.id);

      expect(result).toEqual(mockDbUsers.reviewer1);
      expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { githubId: testUsers.reviewer1.id } });
    });

    it("should return null when user not found", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);

      expect(await userService.getUserByGithubId(999999)).toBeNull();
    });
  });
});
