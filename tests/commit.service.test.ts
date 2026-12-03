import { describe, it, expect, vi, beforeEach } from "vitest";
import { prisma } from "../src/db/client.js";
import { githubApiService } from "../src/services/github-api.service.js";
import { userService } from "../src/services/user.service.js";
import { CommitService } from "../src/services/commit.service.js";
import { patchKeys } from "../src/utils/commit-links.js";

const NOW = new Date("2026-11-06T12:00:00Z");
const AUTHOR = "Tomasz Torbus <tomasz.torbus@shiplink.se>";

vi.mock("../src/services/user.service.js", () => ({
  userService: { rememberEmail: vi.fn() },
}));

const openPR = {
  id: "pr-1",
  provider: "GITHUB",
  bitbucketId: 2088,
  title: "Source tabs",
  url: "https://github.com/shiplink/shiplink/pull/2088",
  workspaceSlug: "shiplink",
  repositorySlug: "Shiplink",
  sourceBranch: "feature/SHIP-467",
  destBranch: "develop",
  state: "OPEN",
  authorId: "u-author",
};

const otherPR = {
  ...openPR,
  id: "pr-2",
  bitbucketId: 2090,
  title: "Release",
  url: "https://github.com/shiplink/shiplink/pull/2090",
  sourceBranch: "release/2026.11",
};

function remoteCommit(hash: string, parent: string, message: string, date: string, githubAuthorId: number | null = null) {
  return {
    sha: hash,
    commit: { message, author: { name: "Tomasz Torbus", email: "tomasz.torbus@shiplink.se", date } },
    author: githubAuthorId === null ? null : { id: githubAuthorId, login: "tomasz" },
    parents: [{ sha: parent }],
  };
}

function newestFirst<T>(commits: T[]): T[] {
  return [...commits].reverse();
}

function storedCommits(specs: { hash: string; parent: string; message: string; firstSeenAt?: Date }[]) {
  const keys = patchKeys(specs.map((spec) => ({ message: spec.message, authorRaw: AUTHOR })));
  return specs.map((spec, position) => ({
    id: `c-${spec.hash}`,
    pullRequestId: "pr-1",
    hash: spec.hash,
    parentHash: spec.parent,
    message: spec.message,
    authorRaw: AUTHOR,
    authoredAt: new Date("2026-10-28T12:00:00Z"),
    patchKey: keys[position]!,
    position,
    firstSeenAt: spec.firstSeenAt ?? new Date("2026-10-28T12:00:00Z"),
    removedAt: null,
  }));
}

const chain = storedCommits([
  { hash: "aaaa1111aaaa1111", parent: "base0000base0000", message: "[SHIP-467] source tabs" },
  { hash: "bbbb2222bbbb2222", parent: "aaaa1111aaaa1111", message: "[SHIP-467] fixes after review" },
  { hash: "cccc3333cccc3333", parent: "bbbb2222bbbb2222", message: "[SHIP-467] more fixes" },
]);

describe("CommitService", () => {
  let service: CommitService;

  beforeEach(() => {
    service = new CommitService();
    vi.mocked(githubApiService.hasCredentials).mockReturnValue(true);
  });

  describe("syncCommits", () => {
    it("stores a pull request's commits oldest first, dated by when they were written on the first sync", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue([]);
      vi.mocked(githubApiService.getPullRequestCommits).mockResolvedValue(newestFirst([
        remoteCommit("bbbb2222", "aaaa1111", "[SHIP-467] second\n", "2026-10-29T10:00:00Z"),
        remoteCommit("aaaa1111", "base0000", "[SHIP-467] first\n", "2026-10-28T10:00:00Z"),
      ]));

      const result = await service.syncCommits("pr-1", NOW);

      expect(result).toEqual({ created: 2, extended: [] });
      expect(githubApiService.getPullRequestCommits).toHaveBeenCalledWith("shiplink", "shiplink", 2088);
      const rows = vi.mocked(prisma.pRCommit.createMany).mock.calls[0]![0]!.data as { hash: string; position: number; firstSeenAt: Date }[];
      expect(rows.map((row) => [row.hash, row.position])).toEqual([
        ["aaaa1111", 0],
        ["bbbb2222", 1],
      ]);
      expect(rows[0]!.firstSeenAt).toEqual(new Date("2026-10-28T10:00:00Z"));
    });

    it("learns a GitHub author's email from their commits", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue([]);
      vi.mocked(githubApiService.getPullRequestCommits).mockResolvedValue([
        remoteCommit("aaaa1111", "base0000", "[SHIP-467] first", "2026-10-28T10:00:00Z", 77),
      ] as never);

      await service.syncCommits("pr-1", NOW);

      expect(userService.rememberEmail).toHaveBeenCalledWith(77, "tomasz.torbus@shiplink.se");
    });

    it("never syncs a Bitbucket-era pull request", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({ ...openPR, provider: "BITBUCKET" } as never);

      expect(await service.syncCommits("pr-1", NOW)).toEqual({ created: 0, extended: [] });
      expect(githubApiService.getPullRequestCommits).not.toHaveBeenCalled();
    });

    it("carries review history across a rebase and only treats genuinely new commits as new", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);
      const original = storedCommits([
        { hash: "old1", parent: "base", message: "[SHIP-467] source tabs", firstSeenAt: new Date("2026-10-28T12:00:00Z") },
        { hash: "old2", parent: "old1", message: "[SHIP-467] fixes", firstSeenAt: new Date("2026-10-29T12:00:00Z") },
      ]);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(original as never);
      vi.mocked(githubApiService.getPullRequestCommits).mockResolvedValue(newestFirst([
        remoteCommit("new3", "new2", "[SHIP-467] fixes", "2026-11-06T11:00:00Z"),
        remoteCommit("new2", "new1", "[SHIP-467] fixes", "2026-10-29T12:00:00Z"),
        remoteCommit("new1", "base2", "[SHIP-467] source tabs", "2026-10-28T12:00:00Z"),
      ]));

      await service.syncCommits("pr-1", NOW);

      const rows = vi.mocked(prisma.pRCommit.createMany).mock.calls[0]![0]!.data as { hash: string; patchKey: string; firstSeenAt: Date }[];
      expect(rows.map((row) => [row.hash, row.firstSeenAt.toISOString()])).toEqual([
        ["new1", "2026-10-28T12:00:00.000Z"],
        ["new2", "2026-10-29T12:00:00.000Z"],
        ["new3", NOW.toISOString()],
      ]);
      expect(rows[0]!.patchKey).toBe(original[0]!.patchKey);
      expect(vi.mocked(prisma.pRCommit.updateMany).mock.calls[0]![0]).toEqual({
        where: { id: { in: ["c-old1", "c-old2"] } },
        data: { removedAt: NOW },
      });
    });

    it("adds newly pushed commits to every open request, from the requested commit to the latest", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);
      const existing = storedCommits([
        { hash: "aaaa1111", parent: "base0000", message: "[SHIP-467] source tabs" },
        { hash: "bbbb2222", parent: "aaaa1111", message: "[SHIP-467] fixes" },
      ]);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(existing as never);
      vi.mocked(githubApiService.getPullRequestCommits).mockResolvedValue(newestFirst([
        remoteCommit("cccc3333", "bbbb2222", "[SHIP-467] more fixes", "2026-11-06T11:00:00Z"),
        remoteCommit("bbbb2222", "aaaa1111", "[SHIP-467] fixes", "2026-10-29T12:00:00Z"),
        remoteCommit("aaaa1111", "base0000", "[SHIP-467] source tabs", "2026-10-28T12:00:00Z"),
      ]));
      vi.mocked(prisma.commitReviewMark.findMany).mockResolvedValue([
        { reviewerId: "u-sarah", patchKey: existing[1]!.patchKey, status: "REQUESTED", requestedById: "u-author" },
      ] as never);

      const result = await service.syncCommits("pr-1", NOW);

      expect(result.extended).toEqual([{ reviewerId: "u-sarah", added: 1 }]);
      const created = vi.mocked(prisma.commitReviewMark.upsert).mock.calls[0]![0].create;
      expect(created).toMatchObject({ reviewerId: "u-sarah", status: "REQUESTED", requestedById: "u-author", requestedAt: NOW });
    });

    it("leaves reviewers who already finished their request alone when more commits arrive", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(openPR as never);
      const existing = storedCommits([{ hash: "aaaa1111", parent: "base0000", message: "[SHIP-467] source tabs" }]);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(existing as never);
      vi.mocked(githubApiService.getPullRequestCommits).mockResolvedValue(newestFirst([
        remoteCommit("bbbb2222", "aaaa1111", "[SHIP-467] fixes", "2026-11-06T11:00:00Z"),
        remoteCommit("aaaa1111", "base0000", "[SHIP-467] source tabs", "2026-10-28T12:00:00Z"),
      ]));
      vi.mocked(prisma.commitReviewMark.findMany).mockResolvedValue([]);

      const result = await service.syncCommits("pr-1", NOW);

      expect(result).toEqual({ created: 1, extended: [] });
      expect(prisma.commitReviewMark.upsert).not.toHaveBeenCalled();
    });

    it("does nothing without a GitHub token", async () => {
      vi.mocked(githubApiService.hasCredentials).mockReturnValue(false);
      expect(await service.syncCommits("pr-1", NOW)).toEqual({ created: 0, extended: [] });
      expect(githubApiService.getPullRequestCommits).not.toHaveBeenCalled();
    });
  });

  describe("requestReview", () => {
    const prWithReviewers = { ...openPR, reviewers: [{ userId: "u-sarah" }, { userId: "u-mike" }] };

    it("requests every commit from the chosen one to the latest, adding to what is already requested", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(prWithReviewers as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(chain as never);
      vi.mocked(prisma.commitReviewMark.findMany).mockResolvedValue([
        { reviewerId: "u-sarah", patchKey: chain[1]!.patchKey, status: "REQUESTED" },
      ] as never);

      const result = await service.requestReview("pr-1", "u-author", ["u-sarah", "u-stranger"], "bbbb2222bbbb2222", NOW);

      expect(result).toEqual({
        ok: true,
        requestedIds: ["u-sarah"],
        commits: [chain[1], chain[2]],
        link: "https://github.com/shiplink/shiplink/pull/2088/files/aaaa1111aaaa1111..cccc3333cccc3333",
      });
      const upserted = vi.mocked(prisma.commitReviewMark.upsert).mock.calls.map((call) => call[0].create.patchKey);
      expect(upserted).toEqual([chain[2]!.patchKey]);
      expect(vi.mocked(prisma.pREvent.create).mock.calls[0]![0].data).toMatchObject({
        eventType: "PR_COMMIT_REVIEW_REQUESTED",
        actorId: "u-sarah",
        payload: { requestedBy: "u-author", count: 2 },
      });
    });

    it("only lets the author request", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(prWithReviewers as never);
      expect(await service.requestReview("pr-1", "u-sarah", ["u-mike"], "aaaa1111aaaa1111")).toEqual({
        ok: false,
        reason: "NOT_AUTHOR",
      });
    });

    it("refuses a commit that is no longer part of the pull request", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue(prWithReviewers as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(chain as never);
      expect(await service.requestReview("pr-1", "u-author", ["u-mike"], "gone")).toEqual({
        ok: false,
        reason: "COMMIT_NOT_FOUND",
      });
    });
  });

  describe("markReviewed", () => {
    it("marks everything requested from the reviewer and reports nothing left", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({ ...openPR, reviewers: [{ userId: "u-sarah" }] } as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(chain as never);
      vi.mocked(prisma.commitReviewMark.findMany).mockResolvedValue([
        { reviewerId: "u-sarah", patchKey: chain[1]!.patchKey, status: "REQUESTED" },
        { reviewerId: "u-sarah", patchKey: chain[2]!.patchKey, status: "REQUESTED" },
        { reviewerId: "u-sarah", patchKey: "dropped-in-rebase", status: "REQUESTED" },
      ] as never);

      const result = await service.markReviewed("pr-1", "u-sarah", "ALL_PENDING", NOW);

      expect(result).toEqual({ ok: true, reviewed: 2, remaining: 0 });
      expect(vi.mocked(prisma.pREvent.create).mock.calls[0]![0].data).toMatchObject({
        eventType: "PR_COMMITS_REVIEWED",
        payload: { count: 2, remaining: 0, hashes: ["bbbb2222bbbb2222", "cccc3333cccc3333"] },
      });
    });

    it("keeps the rest of the request open when only part of it is marked", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({ ...openPR, reviewers: [{ userId: "u-sarah" }] } as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(chain as never);
      vi.mocked(prisma.commitReviewMark.findMany).mockResolvedValue([
        { reviewerId: "u-sarah", patchKey: chain[1]!.patchKey, status: "REQUESTED" },
        { reviewerId: "u-sarah", patchKey: chain[2]!.patchKey, status: "REQUESTED" },
      ] as never);

      const result = await service.markReviewed("pr-1", "u-sarah", { patchKeys: [chain[2]!.patchKey] }, NOW);

      expect(result).toEqual({ ok: true, reviewed: 1, remaining: 1 });
    });

    it("refuses someone who is not a reviewer", async () => {
      vi.mocked(prisma.pullRequest.findUnique).mockResolvedValue({ ...openPR, reviewers: [] } as never);
      expect(await service.markReviewed("pr-1", "u-sarah", "ALL_PENDING")).toEqual({ ok: false, reason: "NOT_REVIEWER" });
    });
  });

  describe("resolveLink", () => {
    it("matches a bare commit link to the PR whose branch carries the commit's issue key", async () => {
      vi.mocked(prisma.pRCommit.findMany).mockImplementation((async (args: { where: { hash?: unknown } }) =>
        args.where.hash ? [] : chain) as never);
      vi.mocked(githubApiService.getCommit).mockResolvedValue(
        remoteCommit("cccc3333cccc3333", "bbbb2222bbbb2222", "[SHIP-467] more fixes\n", "2026-11-02T10:00:00Z")
      );
      vi.mocked(prisma.pullRequest.findMany).mockResolvedValue([otherPR, openPR] as never);

      const result = await service.resolveLink("https://github.com/shiplink/shiplink/commit/cccc3333cccc3333");

      expect(result).toMatchObject({ ok: true, pullRequest: { id: "pr-1" }, commits: [chain[2]] });
    });

    it("asks which PR is meant when a commit without an issue key is in several", async () => {
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue([
        { ...chain[2], message: "hotfix", pullRequest: openPR },
        { ...chain[2], pullRequestId: "pr-2", message: "hotfix", pullRequest: otherPR },
      ] as never);

      const result = await service.resolveLink("https://github.com/shiplink/shiplink/commit/cccc3333");

      expect(result).toMatchObject({ ok: false, reason: "AMBIGUOUS" });
      expect(result.ok === false && result.reason === "AMBIGUOUS" && result.candidates.map((c) => c.bitbucketId)).toEqual([2088, 2090]);
    });

    it("uses the chosen PR once the ambiguity is answered", async () => {
      vi.mocked(prisma.pRCommit.findMany).mockImplementation((async (args: { where: { hash?: unknown } }) =>
        args.where.hash
          ? [
              { ...chain[2], message: "hotfix", pullRequest: openPR },
              { ...chain[2], pullRequestId: "pr-2", message: "hotfix", pullRequest: otherPR },
            ]
          : chain) as never);

      const result = await service.resolveLink("https://github.com/shiplink/shiplink/commit/cccc3333", "pr-1");

      expect(result).toMatchObject({ ok: true, pullRequest: { id: "pr-1" } });
    });

    it("resolves a range link through the PR number in it", async () => {
      vi.mocked(prisma.pullRequest.findMany).mockResolvedValue([openPR] as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(chain as never);

      const result = await service.resolveLink(
        "https://github.com/shiplink/shiplink/pull/2088/files/aaaa1111aaaa..cccc3333cccc"
      );

      expect(result).toMatchObject({ ok: true, commits: [chain[1], chain[2]] });
    });

    it("still finds the commits when a range link is written newest first", async () => {
      vi.mocked(prisma.pullRequest.findMany).mockResolvedValue([openPR] as never);
      vi.mocked(prisma.pRCommit.findMany).mockResolvedValue(chain as never);

      const result = await service.resolveLink(
        "https://github.com/shiplink/shiplink/pull/2088/files/cccc3333cccc..aaaa1111aaaa"
      );

      expect(result).toMatchObject({ ok: true, commits: [chain[1], chain[2]] });
    });

    it("resolves a compare link through the head commit", async () => {
      vi.mocked(prisma.pRCommit.findMany).mockImplementation((async (args: { where: { hash?: unknown } }) =>
        args.where.hash ? [{ ...chain[2], pullRequest: openPR }] : chain) as never);
      vi.mocked(prisma.pullRequest.findMany).mockResolvedValue([openPR] as never);

      const result = await service.resolveLink(
        "https://github.com/shiplink/shiplink/compare/aaaa1111aaaa...cccc3333cccc"
      );

      expect(result).toMatchObject({ ok: true, pullRequest: { id: "pr-1" }, commits: [chain[1], chain[2]] });
    });

    it("rejects links it cannot read", async () => {
      expect(await service.resolveLink("https://example.com")).toEqual({ ok: false, reason: "INVALID_LINK" });
    });
  });
});
