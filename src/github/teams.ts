import { config } from "../config/env.js";
import { GitHubApiError, githubApiService } from "../services/github-api.service.js";
import { prService } from "../services/pr.service.js";
import type { GitHubPullRequest, GitHubReview, GitHubTeam, GitHubUser, IncomingPullRequest } from "../types/github.types.js";
import { isBot, toIncomingPullRequest } from "./pull-request.js";

const MEMBERS_CACHE_MS = 10 * 60_000;

const membersCache = new Map<string, { members: GitHubUser[]; fetchedAt: number }>();

export function clearTeamMembersCache(): void {
  membersCache.clear();
}

export async function teamMembers(owner: string, team: GitHubTeam): Promise<GitHubUser[] | null> {
  if (!githubApiService.hasCredentials()) return null;

  const cacheKey = `${owner}/${team.slug}`.toLowerCase();
  const cached = membersCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < MEMBERS_CACHE_MS) return cached.members;

  try {
    const members = (await githubApiService.getTeamMembers(owner, team.slug)).filter((member) => !isBot(member));
    membersCache.set(cacheKey, { members, fetchedAt: Date.now() });
    return members;
  } catch (error) {
    const hint =
      error instanceof GitHubApiError && (error.status === 403 || error.status === 404)
        ? " (GITHUB_TOKEN needs the organization permission Members: Read-only)"
        : "";
    console.warn(`Could not read members of team ${cacheKey}${hint}:`, error instanceof Error ? error.message : error);
    return cached?.members ?? null;
  }
}

export async function teamReviewers(pr: GitHubPullRequest, team: GitHubTeam): Promise<GitHubUser[] | null> {
  const members = await teamMembers(pr.base.repo.owner.login, team);
  return members?.filter((member) => member.id !== pr.user.id) ?? null;
}

export async function requestedTeamReviewers(
  pr: GitHubPullRequest
): Promise<{ reviewers: GitHubUser[]; complete: boolean }> {
  const perTeam = await Promise.all((pr.requested_teams ?? []).map((team) => teamReviewers(pr, team)));
  return {
    reviewers: perTeam.flatMap((members) => members ?? []),
    complete: perTeam.every((members) => members !== null),
  };
}

export async function currentPullRequest(pr: GitHubPullRequest): Promise<GitHubPullRequest | null> {
  const { owner, name } = pr.base.repo;
  try {
    return await githubApiService.getPullRequest(owner.login, name, pr.number);
  } catch (error) {
    console.warn(`Could not re-read ${owner.login}/${name}#${pr.number}:`, error instanceof Error ? error.message : error);
    return null;
  }
}

export function isTeamRequested(pr: GitHubPullRequest, team: GitHubTeam): boolean {
  return (pr.requested_teams ?? []).some((requested) => requested.id === team.id);
}

export async function toIncomingWithTeams(
  pr: GitHubPullRequest,
  reviews?: GitHubReview[]
): Promise<IncomingPullRequest> {
  const { reviewers } = await requestedTeamReviewers(pr);
  return toIncomingPullRequest(pr, reviews, reviewers);
}

export async function backfillTeamReviewers(): Promise<number> {
  if (!githubApiService.isConfigured()) return 0;
  let addedCount = 0;

  for (const fullName of config.github.repos) {
    const [owner, repo] = fullName.split("/") as [string, string];
    try {
      const open = await githubApiService.listOpenPullRequests(owner, repo);
      for (const pullRequest of open) {
        if (!pullRequest.requested_teams?.length) continue;
        const stored = await prService.getPRByNumber(pullRequest.number, repo, owner);
        if (!stored) continue;
        const { reviewers } = await requestedTeamReviewers(pullRequest);
        addedCount += (await prService.addReviewers(stored.id, reviewers)).length;
      }
    } catch (error) {
      console.error(`Team reviewers: backfill failed for ${fullName}:`, error);
    }
  }

  return addedCount;
}
