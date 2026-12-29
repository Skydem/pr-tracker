import { config } from "../config/env.js";
import type {
  GitHubCommit,
  GitHubPullRequest,
  GitHubReview,
  GitHubUser,
  GitHubUserProfile,
} from "../types/github.types.js";

const API_VERSION = "2022-11-28";
const PAGE_SIZE = 100;

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

class GitHubApiService {
  private get baseUrl(): string {
    return config.github.apiUrl;
  }

  hasCredentials(): boolean {
    return config.github.token !== "";
  }

  isConfigured(): boolean {
    return this.hasCredentials() && config.github.repos.length > 0;
  }

  async listOpenPullRequests(owner: string, repo: string): Promise<GitHubPullRequest[]> {
    return this.getAllPages<GitHubPullRequest>(`/repos/${owner}/${repo}/pulls?state=open`);
  }

  async getPullRequest(owner: string, repo: string, number: number): Promise<GitHubPullRequest> {
    return this.getJson<GitHubPullRequest>(`/repos/${owner}/${repo}/pulls/${number}`);
  }

  async getPullRequestReviews(owner: string, repo: string, number: number): Promise<GitHubReview[]> {
    return this.getAllPages<GitHubReview>(`/repos/${owner}/${repo}/pulls/${number}/reviews`);
  }

  async getPullRequestCommits(owner: string, repo: string, number: number): Promise<GitHubCommit[]> {
    return this.getAllPages<GitHubCommit>(`/repos/${owner}/${repo}/pulls/${number}/commits`);
  }

  async getTeamMembers(org: string, teamSlug: string): Promise<GitHubUser[]> {
    return this.getAllPages<GitHubUser>(`/orgs/${org}/teams/${encodeURIComponent(teamSlug)}/members`);
  }

  async getCommit(owner: string, repo: string, sha: string): Promise<GitHubCommit | null> {
    try {
      return await this.getJson<GitHubCommit>(`/repos/${owner}/${repo}/commits/${sha}`);
    } catch (error) {
      if (error instanceof GitHubApiError && (error.status === 404 || error.status === 422)) return null;
      throw error;
    }
  }

  async getUserProfile(login: string): Promise<GitHubUserProfile | null> {
    try {
      return await this.getJson<GitHubUserProfile>(`/users/${encodeURIComponent(login)}`);
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return null;
      throw error;
    }
  }

  private async getAllPages<T>(path: string): Promise<T[]> {
    const separator = path.includes("?") ? "&" : "?";
    let url: string | null = `${this.baseUrl}${path}${separator}per_page=${PAGE_SIZE}`;
    const items: T[] = [];

    while (url) {
      const response = await this.request(url);
      items.push(...((await response.json()) as T[]));
      url = nextPageUrl(response.headers.get("link"));
    }

    return items;
  }

  private async getJson<T>(path: string): Promise<T> {
    const response = await this.request(`${this.baseUrl}${path}`);
    return (await response.json()) as T;
  }

  private async request(url: string): Promise<Response> {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${config.github.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "pr-tracker",
      },
    });

    if (!response.ok) {
      throw new GitHubApiError(response.status, `GitHub API error: ${response.status} ${response.statusText} (${url})`);
    }

    return response;
  }
}

export function nextPageUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1]!;
  }
  return null;
}

export const githubApiService = new GitHubApiService();
