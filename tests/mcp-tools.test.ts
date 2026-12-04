import { describe, it, expect, vi, beforeEach } from "vitest";
import { prisma } from "../src/db/client.js";
import { dashboardService } from "../src/services/dashboard.service.js";
import { commitService } from "../src/services/commit.service.js";
import {
  markAllPendingReviewed,
  markLinkReviewed,
  requestCommitReview,
  requestWholeReReview,
} from "../src/services/commit-review.flow.js";
import { markReviewed, myReviews, pullRequestStatus, requestReReview } from "../src/mcp/tools.js";
import { userIdFrom } from "../src/mcp/server.js";

vi.mock("../src/services/commit-review.flow.js", () => ({
  markAllPendingReviewed: vi.fn(),
  markLinkReviewed: vi.fn(),
  requestCommitReview: vi.fn(),
  requestWholeReReview: vi.fn(),
  describeLinkFailure: vi.fn(() => "link failure"),
}));

const OPEN_PR = { id: "pr-1", bitbucketId: 21, repositorySlug: "shiplink", isDraft: false };

function boardPR(overrides: Record<string, unknown> = {}) {
  return {
    id: "pr-1",
    bitbucketId: 21,
    title: "Fix rates",
    url: "https://github.com/acme/shiplink/pull/21",
    workspaceSlug: "acme",
    repositorySlug: "shiplink",
    sourceBranch: "fix/rates",
    destBranch: "main",
    authorId: "author-1",
    authorName: "Artem",
    state: "AWAITING_RE_REVIEW",
    stale: false,
    ageMs: 2 * 24 * 60 * 60 * 1000,
    reviewers: [
      {
        userId: "user-1",
        displayName: "Tomasz",
        state: "AWAITING_RE_REVIEW",
        manualReReviewPending: false,
        pendingCommitCount: 2,
        pendingCommitsLink: "https://github.com/acme/shiplink/pull/21/files/a..b",
        newCommitCount: 0,
      },
      {
        userId: "user-2",
        displayName: "Marek",
        state: "APPROVED",
        manualReReviewPending: false,
        pendingCommitCount: 0,
        pendingCommitsLink: null,
        newCommitCount: 0,
      },
    ],
    commits: [],
    waitingOn: ["Tomasz"],
    aiReview: null,
    aiReviewEligible: false,
    hurry: { count: 0, eligible: false, target: null, targetIds: [], coolingDownUserIds: [] },
    ...overrides,
  } as any;
}

describe("MCP tools", () => {
  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "user-1", displayName: "Tomasz" } as any);
    vi.mocked(prisma.pullRequest.findMany).mockResolvedValue([OPEN_PR] as any);
  });

  it("takes the user only from the token's auth info", () => {
    expect(userIdFrom({ token: "t", clientId: "c", scopes: [], extra: { userId: "user-1" } })).toBe("user-1");
    expect(() => userIdFrom(undefined)).toThrow();
  });

  describe("my_reviews", () => {
    it("lists re-reviews with the pending commits and diff link", async () => {
      vi.spyOn(dashboardService, "getPersonBoard").mockResolvedValue({
        userId: "user-1",
        displayName: "Tomasz",
        toReview: [boardPR()],
        authored: [],
        alreadyReviewed: [],
      });

      const outcome = await myReviews("user-1");

      expect(dashboardService.getPersonBoard).toHaveBeenCalledWith("user-1");
      expect(outcome.text).toContain('shiplink#21 "Fix rates" — by Artem, open 2d');
      expect(outcome.text).toContain("Re-review requested from you — 2 commit(s) to review — diff: https://github.com/acme/shiplink/pull/21/files/a..b");
      expect(outcome.text).toContain("Other reviewers: Marek: Approved");
    });

    it("says so when nothing waits", async () => {
      vi.spyOn(dashboardService, "getPersonBoard").mockResolvedValue({
        userId: "user-1",
        displayName: "Tomasz",
        toReview: [],
        authored: [],
        alreadyReviewed: [],
      });

      expect((await myReviews("user-1")).text).toContain("nothing is waiting");
    });
  });

  describe("pull_request_status", () => {
    it("asks for the repo when the number is open in several repos", async () => {
      vi.mocked(prisma.pullRequest.findMany).mockResolvedValue([
        OPEN_PR,
        { ...OPEN_PR, id: "pr-2", repositorySlug: "backend" },
      ] as any);

      const outcome = await pullRequestStatus({ number: 21 });

      expect(outcome.isError).toBe(true);
      expect(outcome.text).toContain("shiplink#21, backend#21");
    });

    it("only looks at open GitHub pull requests, matching the repo case-insensitively", async () => {
      vi.spyOn(dashboardService, "getPullRequest").mockResolvedValue(
        boardPR({ commits: [{ hash: "abc1234def", shortHash: "abc1234", summary: "Fix", authorName: "Artem", firstSeenAt: new Date("2026-12-04T09:00:00Z"), linkToHead: "" }] })
      );

      const outcome = await pullRequestStatus({ number: 21, repo: "Shiplink-se/Shiplink" });

      expect(prisma.pullRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            provider: "GITHUB",
            state: "OPEN",
            bitbucketId: 21,
            repositorySlug: { equals: "Shiplink", mode: "insensitive" },
          },
        })
      );
      expect(outcome.text).toContain("- abc1234 Fix (Artem");
    });
  });

  describe("mark_reviewed", () => {
    it("marks everything pending for the token's user", async () => {
      vi.mocked(markAllPendingReviewed).mockResolvedValue({ ok: true, reviewedCommits: 2, remaining: 0 });

      const outcome = await markReviewed("user-1", { number: 21 });

      expect(markAllPendingReviewed).toHaveBeenCalledWith("pr-1", { userId: "user-1", displayName: "Tomasz" });
      expect(outcome.text).toContain("Marked 2 commit(s) on shiplink#21");
    });

    it("marks only the commits in a link", async () => {
      vi.mocked(markLinkReviewed).mockResolvedValue({ ok: true, pullRequest: OPEN_PR, reviewed: 1, remaining: 1 } as any);

      const outcome = await markReviewed("user-1", { number: 21, link: "https://github.com/acme/shiplink/commit/abc" });

      expect(markLinkReviewed).toHaveBeenCalledWith(
        { userId: "user-1", displayName: "Tomasz" },
        "https://github.com/acme/shiplink/commit/abc",
        "pr-1"
      );
      expect(outcome.text).toContain("1 commit(s) still wait");
    });

    it("explains when the user is not a reviewer", async () => {
      vi.mocked(markAllPendingReviewed).mockResolvedValue({ ok: false, reason: "NOT_REVIEWER" });

      const outcome = await markReviewed("user-1", { number: 21 });

      expect(outcome).toEqual({ text: "You are not a reviewer on shiplink#21.", isError: true });
    });
  });

  describe("request_re_review", () => {
    const reviewerRows = [
      { user: { id: "user-2", displayName: "Marek Miernik", githubLogin: "marek-miernik-se" } },
      { user: { id: "user-3", displayName: "Derbot", githubLogin: "derbot" } },
    ];

    beforeEach(() => {
      vi.mocked(prisma.pRReviewer.findMany).mockResolvedValue(reviewerRows as any);
    });

    it("asks every reviewer for the whole PR when no commit is given", async () => {
      vi.mocked(requestWholeReReview).mockResolvedValue({ ok: true, requestedIds: ["user-2", "user-3"] });

      const outcome = await requestReReview("user-1", { number: 21 });

      expect(requestWholeReReview).toHaveBeenCalledWith("pr-1", { userId: "user-1", displayName: "Tomasz" }, ["user-2", "user-3"]);
      expect(outcome.text).toContain("whole shiplink#21 from Marek Miernik, Derbot");
    });

    it("syncs commits and requests from the commit matching a hash prefix", async () => {
      const sync = vi.spyOn(commitService, "syncCommitsSafely").mockResolvedValue({} as any);
      vi.spyOn(commitService, "activeCommits").mockResolvedValue([
        { hash: "1111111aaaa" },
        { hash: "2222222bbbb" },
      ] as any);
      vi.mocked(requestCommitReview).mockResolvedValue({
        ok: true,
        requestedIds: ["user-2"],
        commits: [{ hash: "2222222bbbb", message: "Fix review notes\n\nbody" }],
        link: "https://github.com/acme/shiplink/pull/21/files/1111111aaaa..2222222bbbb",
      } as any);

      const outcome = await requestReReview("user-1", { number: 21, fromCommit: "2222222", reviewers: ["@marek"] });

      expect(sync).toHaveBeenCalledWith("pr-1");
      expect(requestCommitReview).toHaveBeenCalledWith(
        "pr-1",
        { userId: "user-1", displayName: "Tomasz" },
        ["user-2"],
        "2222222bbbb"
      );
      expect(outcome.text).toContain("- 2222222 Fix review notes");
    });

    it("rejects an ambiguous or unknown hash prefix", async () => {
      vi.spyOn(commitService, "syncCommitsSafely").mockResolvedValue({} as any);
      vi.spyOn(commitService, "activeCommits").mockResolvedValue([
        { hash: "abcdef01" },
        { hash: "abcdef02" },
      ] as any);

      expect((await requestReReview("user-1", { number: 21, fromCommit: "abcdef0" })).text).toContain("several commits");
      expect((await requestReReview("user-1", { number: 21, fromCommit: "9999999" })).text).toContain("is not in shiplink#21");
      expect((await requestReReview("user-1", { number: 21, fromCommit: "abc" })).isError).toBe(true);
      expect(requestCommitReview).not.toHaveBeenCalled();
    });

    it("only accepts reviewers of the PR", async () => {
      const outcome = await requestReReview("user-1", { number: 21, reviewers: ["Zbigniew"] });

      expect(outcome.isError).toBe(true);
      expect(outcome.text).toContain("Not a reviewer on this PR: Zbigniew");
      expect(outcome.text).toContain("Marek Miernik (marek-miernik-se)");
      expect(requestWholeReReview).not.toHaveBeenCalled();
    });

    it("explains that only the author can ask", async () => {
      vi.mocked(requestWholeReReview).mockResolvedValue({ ok: false, reason: "NOT_AUTHOR" });

      const outcome = await requestReReview("user-1", { number: 21 });

      expect(outcome).toEqual({ text: "Only the author of shiplink#21 can request a re-review.", isError: true });
    });
  });
});
