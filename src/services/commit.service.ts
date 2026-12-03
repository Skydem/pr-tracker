import type { PRCommit, PullRequest } from "@prisma/client";
import type { GitHubCommit } from "../types/github.types.js";
import { prisma } from "../db/client.js";
import { githubApiService } from "./github-api.service.js";
import { userService } from "./user.service.js";
import {
  branchMatchesIssueKey,
  commitsInRange,
  extractIssueKey,
  hashMatches,
  isSameRepo,
  linkForCommitSpan,
  parseCommitLink,
  patchKeys,
  repoRefOf,
  type ParsedCommitLink,
  type RepoRef,
} from "../utils/commit-links.js";

export interface LinkCandidate {
  id: string;
  bitbucketId: number;
  title: string;
  repositorySlug: string;
  authorId: string;
}

export type CommitLinkResolution =
  | { ok: true; pullRequest: PullRequest; commits: PRCommit[] }
  | { ok: false; reason: "INVALID_LINK" | "PR_NOT_FOUND" | "COMMITS_NOT_FOUND" }
  | { ok: false; reason: "AMBIGUOUS"; candidates: LinkCandidate[] };

export type RequestCommitReviewResult =
  | { ok: true; requestedIds: string[]; commits: PRCommit[]; link: string }
  | { ok: false; reason: "NOT_FOUND" | "NOT_AUTHOR" | "NO_REVIEWERS_SELECTED" | "COMMIT_NOT_FOUND" };

export type MarkCommitsReviewedResult =
  | { ok: true; reviewed: number; remaining: number }
  | { ok: false; reason: "NOT_FOUND" | "NOT_REVIEWER" | "NOTHING_TO_MARK" };

export type MarkFromLinkResult =
  | { ok: true; pullRequest: PullRequest; reviewed: number; remaining: number }
  | Exclude<CommitLinkResolution, { ok: true }>
  | { ok: false; reason: "NOT_REVIEWER" | "NOTHING_TO_MARK" | "NOT_FOUND" };

type MarkScope = { patchKeys: string[] } | "ALL_PENDING";

export interface ExtendedRequest {
  reviewerId: string;
  added: number;
}

export interface SyncResult {
  created: number;
  extended: ExtendedRequest[];
}

const EMPTY_SYNC: SyncResult = { created: 0, extended: [] };

const EVENT_HASH_LIMIT = 50;

export class CommitService {
  async syncCommits(pullRequestId: string, now: Date = new Date()): Promise<SyncResult> {
    if (!githubApiService.hasCredentials()) return EMPTY_SYNC;

    const pr = await prisma.pullRequest.findUnique({ where: { id: pullRequestId } });
    if (!pr || pr.provider !== "GITHUB") return EMPTY_SYNC;

    const repo = repoRefOf(pr);
    const remote = (await githubApiService.getPullRequestCommits(repo.workspace, repo.repo, pr.bitbucketId)).map(
      toStoredCommitShape
    );
    await this.rememberAuthorEmails(remote);

    const existing = await prisma.pRCommit.findMany({ where: { pullRequestId } });
    const isInitialSync = existing.length === 0;
    const keys = patchKeys(remote.map((commit) => ({ message: commit.message, authorRaw: commit.author.raw })));
    const existingByHash = new Map(existing.map((commit) => [commit.hash, commit]));
    const firstSeenByKey = new Map<string, Date>();

    for (const commit of existing) {
      const known = firstSeenByKey.get(commit.patchKey);
      if (!known || commit.firstSeenAt < known) firstSeenByKey.set(commit.patchKey, commit.firstSeenAt);
    }

    const toCreate: Omit<PRCommit, "id" | "removedAt">[] = [];

    for (const [position, commit] of remote.entries()) {
      const patchKey = keys[position]!;
      const known = existingByHash.get(commit.hash);

      if (known) {
        if (known.position !== position || known.removedAt !== null || known.patchKey !== patchKey) {
          await prisma.pRCommit.update({
            where: { id: known.id },
            data: { position, patchKey, removedAt: null },
          });
        }
        continue;
      }

      const authoredAt = new Date(commit.date);
      toCreate.push({
        pullRequestId,
        hash: commit.hash,
        parentHash: commit.parents[0]?.hash ?? null,
        message: commit.message,
        authorRaw: commit.author.raw,
        authoredAt,
        patchKey,
        position,
        firstSeenAt:
          firstSeenByKey.get(patchKey) ?? (isInitialSync && authoredAt < now ? authoredAt : now),
      });
    }

    if (toCreate.length > 0) {
      await prisma.pRCommit.createMany({ data: toCreate, skipDuplicates: true });
    }

    const remoteHashes = new Set(remote.map((commit) => commit.hash));
    const removedIds = existing
      .filter((commit) => commit.removedAt === null && !remoteHashes.has(commit.hash))
      .map((commit) => commit.id);

    if (removedIds.length > 0) {
      await prisma.pRCommit.updateMany({ where: { id: { in: removedIds } }, data: { removedAt: now } });
    }

    const newKeys = isInitialSync
      ? []
      : toCreate.map((commit) => commit.patchKey).filter((key) => !firstSeenByKey.has(key));

    return {
      created: toCreate.length,
      extended: await this.extendOpenRequests(pullRequestId, new Set(keys), newKeys, now),
    };
  }

  async syncCommitsSafely(pullRequestId: string): Promise<SyncResult> {
    try {
      return await this.syncCommits(pullRequestId);
    } catch (error) {
      console.error(`[CommitService] Failed to sync commits for PR ${pullRequestId}:`, error);
      return EMPTY_SYNC;
    }
  }

  private async rememberAuthorEmails(commits: RemoteCommit[]): Promise<void> {
    const seen = new Set<number>();
    for (const commit of commits) {
      if (commit.githubAuthorId === null || seen.has(commit.githubAuthorId) || !commit.email) continue;
      seen.add(commit.githubAuthorId);
      try {
        await userService.rememberEmail(commit.githubAuthorId, commit.email);
      } catch (error) {
        console.error("[CommitService] Failed to remember author email:", error);
      }
    }
  }

  private async extendOpenRequests(
    pullRequestId: string,
    activeKeys: Set<string>,
    newKeys: string[],
    now: Date
  ): Promise<ExtendedRequest[]> {
    if (newKeys.length === 0) return [];

    const requested = await prisma.commitReviewMark.findMany({
      where: { pullRequestId, status: "REQUESTED" },
      orderBy: { requestedAt: "desc" },
    });

    const openRequests = new Map<string, string | null>();
    for (const mark of requested) {
      if (!activeKeys.has(mark.patchKey) || openRequests.has(mark.reviewerId)) continue;
      openRequests.set(mark.reviewerId, mark.requestedById);
    }

    const extended: ExtendedRequest[] = [];

    for (const [reviewerId, requestedById] of openRequests) {
      for (const patchKey of newKeys) {
        await prisma.commitReviewMark.upsert({
          where: { pullRequestId_reviewerId_patchKey: { pullRequestId, reviewerId, patchKey } },
          create: { pullRequestId, reviewerId, patchKey, status: "REQUESTED", requestedById, requestedAt: now },
          update: { status: "REQUESTED", requestedById, requestedAt: now, reviewedAt: null },
        });
      }
      extended.push({ reviewerId, added: newKeys.length });
    }

    return extended;
  }

  async pendingSpan(
    pullRequestId: string,
    reviewerId: string
  ): Promise<{ commits: PRCommit[]; link: string | null }> {
    const [pr, commits, marks] = await Promise.all([
      prisma.pullRequest.findUnique({ where: { id: pullRequestId } }),
      this.activeCommits(pullRequestId),
      prisma.commitReviewMark.findMany({ where: { pullRequestId, reviewerId, status: "REQUESTED" } }),
    ]);
    const pendingKeys = new Set(marks.map((mark) => mark.patchKey));
    const pending = commits.filter((commit) => pendingKeys.has(commit.patchKey));
    if (!pr || pending.length === 0) return { commits: pending, link: null };
    return {
      commits: pending,
      link: linkForCommitSpan(repoRefOf(pr), pr.bitbucketId, pending[0]!, pending[pending.length - 1]!),
    };
  }

  async backfillOpenPullRequests(): Promise<{ synced: number; failed: number }> {
    if (!githubApiService.hasCredentials()) return { synced: 0, failed: 0 };

    const missing = await prisma.pullRequest.findMany({
      where: { provider: "GITHUB", state: "OPEN", commits: { none: {} } },
      select: { id: true },
    });

    let synced = 0;
    let failed = 0;

    for (const pr of missing) {
      try {
        await this.syncCommits(pr.id);
        synced += 1;
      } catch (error) {
        failed += 1;
        console.error(`[CommitService] Backfill failed for PR ${pr.id}:`, error);
      }
    }

    return { synced, failed };
  }

  async activeCommits(pullRequestId: string): Promise<PRCommit[]> {
    return prisma.pRCommit.findMany({
      where: { pullRequestId, removedAt: null },
      orderBy: { position: "asc" },
    });
  }

  async requestReview(
    pullRequestId: string,
    requesterId: string,
    reviewerIds: string[],
    fromHash: string,
    now: Date = new Date()
  ): Promise<RequestCommitReviewResult> {
    return this.requestCommits(pullRequestId, requesterId, reviewerIds, now, (commits) => {
      const startIndex = commits.findIndex((commit) => commit.hash === fromHash);
      return startIndex === -1 ? [] : commits.slice(startIndex);
    });
  }

  private async requestCommits(
    pullRequestId: string,
    requesterId: string,
    reviewerIds: string[],
    now: Date,
    selectCommits: (activeCommits: PRCommit[]) => PRCommit[]
  ): Promise<RequestCommitReviewResult> {
    const pr = await prisma.pullRequest.findUnique({
      where: { id: pullRequestId },
      include: { reviewers: true },
    });

    if (!pr || pr.state !== "OPEN") return { ok: false, reason: "NOT_FOUND" };
    if (pr.authorId !== requesterId) return { ok: false, reason: "NOT_AUTHOR" };

    const eligible = new Set(pr.reviewers.map((reviewer) => reviewer.userId));
    const targetIds = [...new Set(reviewerIds)].filter((id) => eligible.has(id));
    if (targetIds.length === 0) return { ok: false, reason: "NO_REVIEWERS_SELECTED" };

    const requested = selectCommits(await this.activeCommits(pullRequestId));
    if (requested.length === 0) return { ok: false, reason: "COMMIT_NOT_FOUND" };

    const requestedKeys = requested.map((commit) => commit.patchKey);

    const existingMarks = await prisma.commitReviewMark.findMany({
      where: { pullRequestId, reviewerId: { in: targetIds }, patchKey: { in: requestedKeys } },
    });
    const alreadyRequested = new Set(
      existingMarks
        .filter((mark) => mark.status === "REQUESTED")
        .map((mark) => `${mark.reviewerId}:${mark.patchKey}`)
    );

    for (const reviewerId of targetIds) {
      for (const patchKey of requestedKeys) {
        if (alreadyRequested.has(`${reviewerId}:${patchKey}`)) continue;
        await prisma.commitReviewMark.upsert({
          where: { pullRequestId_reviewerId_patchKey: { pullRequestId, reviewerId, patchKey } },
          create: {
            pullRequestId,
            reviewerId,
            patchKey,
            status: "REQUESTED",
            requestedById: requesterId,
            requestedAt: now,
          },
          update: { status: "REQUESTED", requestedById: requesterId, requestedAt: now, reviewedAt: null },
        });
      }

      await prisma.pREvent.create({
        data: {
          pullRequestId,
          eventType: "PR_COMMIT_REVIEW_REQUESTED",
          actorId: reviewerId,
          payload: {
            requestedBy: requesterId,
            from: requested[0]!.hash,
            to: requested[requested.length - 1]!.hash,
            count: requested.length,
          },
        },
      });
    }

    return {
      ok: true,
      requestedIds: targetIds,
      commits: requested,
      link: linkForCommitSpan(repoRefOf(pr), pr.bitbucketId, requested[0]!, requested[requested.length - 1]!),
    };
  }

  async markReviewed(
    pullRequestId: string,
    reviewerId: string,
    scope: MarkScope,
    now: Date = new Date()
  ): Promise<MarkCommitsReviewedResult> {
    const pr = await prisma.pullRequest.findUnique({
      where: { id: pullRequestId },
      include: { reviewers: true },
    });

    if (!pr || pr.state !== "OPEN") return { ok: false, reason: "NOT_FOUND" };
    if (!pr.reviewers.some((reviewer) => reviewer.userId === reviewerId)) {
      return { ok: false, reason: "NOT_REVIEWER" };
    }

    const commits = await this.activeCommits(pullRequestId);
    const marks = await prisma.commitReviewMark.findMany({ where: { pullRequestId, reviewerId } });
    const pendingKeys = new Set(
      marks.filter((mark) => mark.status === "REQUESTED").map((mark) => mark.patchKey)
    );
    const activeKeys = new Set(commits.map((commit) => commit.patchKey));

    const keysToMark =
      scope === "ALL_PENDING"
        ? [...pendingKeys].filter((key) => activeKeys.has(key))
        : [...new Set(scope.patchKeys)];

    if (keysToMark.length === 0) return { ok: false, reason: "NOTHING_TO_MARK" };

    for (const patchKey of keysToMark) {
      await prisma.commitReviewMark.upsert({
        where: { pullRequestId_reviewerId_patchKey: { pullRequestId, reviewerId, patchKey } },
        create: { pullRequestId, reviewerId, patchKey, status: "REVIEWED", reviewedAt: now },
        update: { status: "REVIEWED", reviewedAt: now },
      });
      pendingKeys.delete(patchKey);
    }

    const remaining = [...pendingKeys].filter((key) => activeKeys.has(key)).length;
    const markedSet = new Set(keysToMark);

    await prisma.pREvent.create({
      data: {
        pullRequestId,
        eventType: "PR_COMMITS_REVIEWED",
        actorId: reviewerId,
        payload: {
          count: keysToMark.length,
          remaining,
          hashes: commits
            .filter((commit) => markedSet.has(commit.patchKey))
            .map((commit) => commit.hash)
            .slice(0, EVENT_HASH_LIMIT),
        },
      },
    });

    return { ok: true, reviewed: keysToMark.length, remaining };
  }

  async pendingCount(pullRequestId: string, reviewerId: string): Promise<number> {
    const [commits, marks] = await Promise.all([
      this.activeCommits(pullRequestId),
      prisma.commitReviewMark.findMany({ where: { pullRequestId, reviewerId, status: "REQUESTED" } }),
    ]);
    const pendingKeys = new Set(marks.map((mark) => mark.patchKey));
    return commits.filter((commit) => pendingKeys.has(commit.patchKey)).length;
  }

  async resolvePendingOnVerdict(pullRequestId: string, reviewerId: string, now: Date = new Date()): Promise<void> {
    await prisma.commitReviewMark.updateMany({
      where: { pullRequestId, reviewerId, status: "REQUESTED" },
      data: { status: "REVIEWED", reviewedAt: now },
    });
  }

  async resolveLink(link: string, preferredPullRequestId?: string): Promise<CommitLinkResolution> {
    const parsed = parseCommitLink(link);
    if (!parsed) return { ok: false, reason: "INVALID_LINK" };

    const linkRepo: RepoRef = { workspace: parsed.workspace, repo: parsed.repo };

    let pullRequest: PullRequest | null;

    const linkedPrId = parsed.prId;

    if (linkedPrId !== null) {
      pullRequest = await this.findOpenPRByNumber(linkRepo, linkedPrId);
    } else {
      const candidates = await this.candidatePRsForCommit(
        linkRepo,
        parsed.kind === "commit" ? parsed.hash : parsed.headHash
      );
      const preferred = candidates.find((candidate) => candidate.id === preferredPullRequestId);

      if (preferred) {
        pullRequest = preferred;
      } else if (candidates.length > 1) {
        return {
          ok: false,
          reason: "AMBIGUOUS",
          candidates: candidates.map((candidate) => ({
            id: candidate.id,
            bitbucketId: candidate.bitbucketId,
            title: candidate.title,
            repositorySlug: candidate.repositorySlug,
            authorId: candidate.authorId,
          })),
        };
      } else {
        pullRequest = candidates[0] ?? null;
      }
    }

    if (!pullRequest) return { ok: false, reason: "PR_NOT_FOUND" };

    const commits = await this.commitsForLink(pullRequest.id, parsed);
    if (commits.length === 0) return { ok: false, reason: "COMMITS_NOT_FOUND" };

    return { ok: true, pullRequest, commits };
  }

  async markReviewedFromLink(
    reviewerId: string,
    link: string,
    preferredPullRequestId?: string
  ): Promise<MarkFromLinkResult> {
    const resolution = await this.resolveLink(link, preferredPullRequestId);
    if (!resolution.ok) return resolution;

    const result = await this.markReviewed(resolution.pullRequest.id, reviewerId, {
      patchKeys: resolution.commits.map((commit) => commit.patchKey),
    });
    if (!result.ok) return result;

    return { ok: true, pullRequest: resolution.pullRequest, reviewed: result.reviewed, remaining: result.remaining };
  }

  private async commitsForLink(pullRequestId: string, parsed: ParsedCommitLink): Promise<PRCommit[]> {
    const select = (commits: PRCommit[]) =>
      parsed.kind === "commit"
        ? commits.filter((commit) => hashMatches(commit.hash, parsed.hash))
        : rangeEitherWay(commits, parsed.headHash, parsed.baseHash);

    const stored = select(await this.activeCommits(pullRequestId));
    if (stored.length > 0) return stored;

    await this.syncCommitsSafely(pullRequestId);
    return select(await this.activeCommits(pullRequestId));
  }

  private async findOpenPRByNumber(repo: RepoRef, bitbucketId: number): Promise<PullRequest | null> {
    const prs = await prisma.pullRequest.findMany({ where: { provider: "GITHUB", bitbucketId, state: "OPEN" } });
    return prs.find((pr) => isSameRepo(repoRefOf(pr), repo)) ?? null;
  }

  private async candidatePRsForCommit(repo: RepoRef, hash: string): Promise<PullRequest[]> {
    const stored = await prisma.pRCommit.findMany({
      where: { hash: { startsWith: hash }, removedAt: null, pullRequest: { provider: "GITHUB", state: "OPEN" } },
      include: { pullRequest: true },
    });

    const storedPRs = uniqueById(
      stored.map((commit) => commit.pullRequest).filter((pr) => isSameRepo(repoRefOf(pr), repo))
    );

    const message = stored[0]?.message ?? (await this.fetchCommitMessage(repo, hash));
    const issueKey = message ? extractIssueKey(message) : null;
    if (issueKey === null) return storedPRs;

    const openPRs = await prisma.pullRequest.findMany({ where: { provider: "GITHUB", state: "OPEN" } });
    const keyPRs = openPRs.filter(
      (pr) => isSameRepo(repoRefOf(pr), repo) && branchMatchesIssueKey(pr.sourceBranch, issueKey)
    );

    if (keyPRs.length === 0) return storedPRs;
    if (keyPRs.length === 1) return keyPRs;

    const storedIds = new Set(storedPRs.map((pr) => pr.id));
    const overlap = keyPRs.filter((pr) => storedIds.has(pr.id));
    return overlap.length > 0 ? overlap : keyPRs;
  }

  private async fetchCommitMessage(repo: RepoRef, hash: string): Promise<string | null> {
    if (!githubApiService.hasCredentials()) return null;
    try {
      const commit = await githubApiService.getCommit(repo.workspace, repo.repo, hash);
      return commit?.commit.message ?? null;
    } catch (error) {
      console.error(`[CommitService] Failed to fetch commit ${hash}:`, error);
      return null;
    }
  }
}

interface RemoteCommit {
  hash: string;
  message: string;
  date: string;
  author: { raw: string };
  parents: { hash: string }[];
  githubAuthorId: number | null;
  email: string | null;
}

function toStoredCommitShape(commit: GitHubCommit): RemoteCommit {
  const author = commit.commit.author ?? commit.commit.committer ?? null;
  const name = author?.name ?? commit.author?.login ?? "unknown";
  const email = author?.email ?? null;
  return {
    hash: commit.sha,
    message: commit.commit.message,
    date: author?.date ?? new Date().toISOString(),
    author: { raw: email ? `${name} <${email}>` : name },
    parents: commit.parents.map((parent) => ({ hash: parent.sha })),
    githubAuthorId: commit.author?.id ?? null,
    email,
  };
}

function rangeEitherWay<T extends PRCommit>(commits: T[], headHash: string, baseHash: string): T[] {
  const head = commits.find((commit) => hashMatches(commit.hash, headHash));
  const base = commits.find((commit) => hashMatches(commit.hash, baseHash));
  const isReversed = head !== undefined && base !== undefined && head.position < base.position;
  const forward = isReversed ? [] : commitsInRange(commits, headHash, baseHash);
  if (forward.length > 0) return forward;
  return commitsInRange(commits, baseHash, headHash);
}

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

export const commitService = new CommitService();
