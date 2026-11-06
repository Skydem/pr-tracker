import { config } from "../config/env.js";
import type { BitbucketCommit, BitbucketPullRequest } from "../types/bitbucket.types.js";

interface BitbucketPaginatedResponse<T> {
  values: T[];
  next?: string;
  page?: number;
  size?: number;
}

class BitbucketApiService {
  private baseUrl = "https://api.bitbucket.org/2.0";

  private getAuthHeader(): string {
    const credentials = `${config.bitbucket.email}:${config.bitbucket.apiToken}`;
    return `Basic ${Buffer.from(credentials).toString("base64")}`;
  }

  hasCredentials(): boolean {
    return !!(config.bitbucket.email && config.bitbucket.apiToken);
  }

  isConfigured(): boolean {
    return !!(
      config.bitbucket.workspace &&
      config.bitbucket.email &&
      config.bitbucket.apiToken &&
      config.bitbucket.repos.length > 0
    );
  }

  async getPullRequests(repoSlug: string): Promise<BitbucketPullRequest[]> {
    const prIds: number[] = [];
    let url: string | null =
      `${this.baseUrl}/repositories/${config.bitbucket.workspace}/${repoSlug}/pullrequests?state=OPEN&pagelen=50`;

    while (url) {
      const response = await fetch(url, {
        headers: {
          Authorization: this.getAuthHeader(),
          Accept: "application/json",
        },
      });

      if (!response.ok) {
        throw new Error(
          `Bitbucket API error: ${response.status} ${response.statusText}`
        );
      }

      const data =
        (await response.json()) as BitbucketPaginatedResponse<{ id: number }>;
      prIds.push(...data.values.map((pr) => pr.id));
      url = data.next ?? null;
    }

    const allPRs: BitbucketPullRequest[] = [];
    for (const prId of prIds) {
      const pr = await this.getPullRequest(repoSlug, prId);
      allPRs.push(pr);
    }

    return allPRs;
  }

  async getPullRequest(repoSlug: string, prId: number): Promise<BitbucketPullRequest> {
    const url = `${this.baseUrl}/repositories/${config.bitbucket.workspace}/${repoSlug}/pullrequests/${prId}`;

    const response = await fetch(url, {
      headers: {
        Authorization: this.getAuthHeader(),
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(
        `Bitbucket API error: ${response.status} ${response.statusText}`
      );
    }

    return (await response.json()) as BitbucketPullRequest;
  }

  async getLatestCommit(
    repoSlug: string,
    prId: number
  ): Promise<{ hash: string; date: Date } | null> {
    const url = `${this.baseUrl}/repositories/${config.bitbucket.workspace}/${repoSlug}/pullrequests/${prId}/commits?pagelen=1`;

    const response = await fetch(url, {
      headers: {
        Authorization: this.getAuthHeader(),
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(
        `Bitbucket API error: ${response.status} ${response.statusText}`
      );
    }

    const data = (await response.json()) as BitbucketPaginatedResponse<{
      hash: string;
      date: string;
    }>;

    const latest = data.values[0];
    if (!latest) return null;

    return { hash: latest.hash, date: new Date(latest.date) };
  }

  async getPullRequestCommits(
    workspace: string,
    repoSlug: string,
    prId: number
  ): Promise<BitbucketCommit[]> {
    const commits: BitbucketCommit[] = [];
    let url: string | null =
      `${this.baseUrl}/repositories/${workspace}/${repoSlug}/pullrequests/${prId}/commits?pagelen=50`;

    while (url) {
      const data: BitbucketPaginatedResponse<BitbucketCommit> = await this.getJson(url);
      commits.push(...data.values);
      url = data.next ?? null;
    }

    return commits;
  }

  async getCommit(workspace: string, repoSlug: string, hash: string): Promise<BitbucketCommit | null> {
    const url = `${this.baseUrl}/repositories/${workspace}/${repoSlug}/commit/${hash}`;
    const response = await fetch(url, {
      headers: { Authorization: this.getAuthHeader(), Accept: "application/json" },
    });

    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Bitbucket API error: ${response.status} ${response.statusText}`);
    }

    return (await response.json()) as BitbucketCommit;
  }

  private async getJson<T>(url: string): Promise<T> {
    const response = await fetch(url, {
      headers: { Authorization: this.getAuthHeader(), Accept: "application/json" },
    });

    if (!response.ok) {
      throw new Error(`Bitbucket API error: ${response.status} ${response.statusText}`);
    }

    return (await response.json()) as T;
  }
}

export const bitbucketApiService = new BitbucketApiService();
