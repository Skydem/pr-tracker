import { githubApiService } from "../services/github-api.service.js";
import { prService, type PRWithReviewers } from "../services/pr.service.js";
import { commitService } from "../services/commit.service.js";
import { toIncomingPullRequest } from "./pull-request.js";

export async function importPullRequest(owner: string, repo: string, number: number): Promise<PRWithReviewers | null> {
  if (!githubApiService.hasCredentials()) return null;
  const [pullRequest, reviews] = await Promise.all([
    githubApiService.getPullRequest(owner, repo, number),
    githubApiService.getPullRequestReviews(owner, repo, number),
  ]);
  const pr = await prService.createOrUpdatePR(toIncomingPullRequest(pullRequest, reviews));
  await commitService.syncCommitsSafely(pr.id);
  return pr;
}

export async function importOpenPullRequests(owner: string, repo: string): Promise<number> {
  const open = await githubApiService.listOpenPullRequests(owner, repo);
  for (const pullRequest of open) {
    const reviews = await githubApiService.getPullRequestReviews(owner, repo, pullRequest.number);
    const pr = await prService.createOrUpdatePR(toIncomingPullRequest(pullRequest, reviews));
    await commitService.syncCommitsSafely(pr.id);
  }
  return open.length;
}
