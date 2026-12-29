import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/config/env.js", () => ({
  config: { github: { repos: ["acme-corp/backend-api"] } },
}));

vi.mock("../src/services/pr.service.js", () => ({
  prService: { getPRByNumber: vi.fn(), addReviewers: vi.fn() },
}));

import { backfillTeamReviewers, clearTeamMembersCache, toIncomingWithTeams } from "../src/github/teams.js";
import { githubApiService } from "../src/services/github-api.service.js";
import { prService } from "../src/services/pr.service.js";
import { createPullRequest, testUsers } from "./fixtures/github-payloads.js";

const frontend = { id: 21, name: "Frontend", slug: "frontend" };
const teamPR = createPullRequest({ requested_reviewers: [], requested_teams: [frontend] });

describe("team reviewers", () => {
  beforeEach(() => {
    clearTeamMembersCache();
    vi.mocked(githubApiService.hasCredentials).mockReturnValue(true);
    vi.mocked(githubApiService.isConfigured).mockReturnValue(true);
    vi.mocked(githubApiService.getTeamMembers).mockResolvedValue([testUsers.reviewer1, testUsers.reviewer2]);
  });

  it("keeps the verdict of a member who already reviewed", async () => {
    const incoming = await toIncomingWithTeams(teamPR, [
      { id: 1, user: testUsers.reviewer1, state: "APPROVED", submitted_at: "2024-01-11T10:00:00Z" },
    ]);

    expect(incoming.reviewers).toEqual([testUsers.reviewer1, testUsers.reviewer2]);
    expect(incoming.reviewerVerdicts).toEqual([{ user: testUsers.reviewer1, status: "APPROVED" }]);
  });

  it("reads a team once for several PRs", async () => {
    await toIncomingWithTeams(teamPR);
    await toIncomingWithTeams(teamPR);

    expect(githubApiService.getTeamMembers).toHaveBeenCalledTimes(1);
  });

  it("backfills only stored open PRs that have a team requested", async () => {
    vi.mocked(githubApiService.listOpenPullRequests).mockResolvedValue([
      teamPR,
      createPullRequest({ number: 43 }),
      { ...teamPR, number: 44 },
    ]);
    vi.mocked(prService.getPRByNumber).mockImplementation(
      async (number) => (number === 42 ? { id: "pr-42" } : null) as never
    );
    vi.mocked(prService.addReviewers).mockResolvedValue(["u-mike"]);

    expect(await backfillTeamReviewers()).toBe(1);
    expect(vi.mocked(prService.addReviewers).mock.calls).toEqual([
      ["pr-42", [testUsers.reviewer1, testUsers.reviewer2]],
    ]);
  });
});
