/**
 * Realistic GitHub webhook payloads (pull_request, pull_request_review, *_comment)
 * plus the database rows they correspond to.
 */

import type {
  GitHubPullRequest,
  GitHubPullRequestEvent,
  GitHubPullRequestReviewEvent,
  GitHubPullRequestReviewCommentEvent,
  GitHubIssueCommentEvent,
  GitHubRepository,
  GitHubUser,
} from "../../src/types/github.types.js";

export const testUsers = {
  author: { id: 1001, login: "john-dev", type: "User" } as GitHubUser,
  reviewer1: { id: 1002, login: "sarah-review", type: "User" } as GitHubUser,
  reviewer2: { id: 1003, login: "mike-techlead", type: "User" } as GitHubUser,
  reviewer3: { id: 1004, login: "emma-senior", type: "User" } as GitHubUser,
  externalContributor: { id: 1005, login: "alex-ext", type: "User" } as GitHubUser,
  bot: { id: 9001, login: "coderabbitai[bot]", type: "Bot" } as GitHubUser,
};

export const testRepository: GitHubRepository = {
  name: "backend-api",
  full_name: "acme-corp/backend-api",
  owner: { id: 5000, login: "acme-corp", type: "Organization" },
};

export function createPullRequest(overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest {
  return {
    number: 42,
    title: "Add user authentication module",
    state: "open",
    draft: false,
    merged: false,
    merged_at: null,
    html_url: "https://github.com/acme-corp/backend-api/pull/42",
    user: testUsers.author,
    requested_reviewers: [testUsers.reviewer1, testUsers.reviewer2],
    head: { ref: "feature/user-auth", sha: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111" },
    base: { ref: "develop", repo: testRepository },
    created_at: "2024-01-10T10:00:00Z",
    updated_at: "2024-01-10T10:00:00Z",
    ...overrides,
  };
}

export function pullRequestEvent(
  action: string,
  pullRequest: GitHubPullRequest = createPullRequest(),
  extra: Partial<GitHubPullRequestEvent> = {}
): GitHubPullRequestEvent {
  return {
    action,
    number: pullRequest.number,
    pull_request: pullRequest,
    repository: testRepository,
    sender: pullRequest.user,
    ...extra,
  };
}

export function reviewEvent(
  state: "approved" | "changes_requested" | "commented",
  reviewer: GitHubUser,
  body: string | null = null,
  pullRequest: GitHubPullRequest = createPullRequest({ requested_reviewers: [] })
): GitHubPullRequestReviewEvent {
  return {
    action: "submitted",
    review: { id: 7000, user: reviewer, state, body, submitted_at: "2024-01-11T10:00:00Z" },
    pull_request: pullRequest,
    repository: testRepository,
    sender: reviewer,
  };
}

export function reviewCommentEvent(
  commenter: GitHubUser,
  pullRequest: GitHubPullRequest = createPullRequest()
): GitHubPullRequestReviewCommentEvent {
  return {
    action: "created",
    comment: { id: 8000, user: commenter, body: "nit" },
    pull_request: pullRequest,
    repository: testRepository,
    sender: commenter,
  };
}

export function issueCommentEvent(commenter: GitHubUser, number = 42, onPullRequest = true): GitHubIssueCommentEvent {
  return {
    action: "created",
    comment: { id: 8100, user: commenter, body: "LGTM?" },
    issue: { number, ...(onPullRequest ? { pull_request: { url: `https://api.github.com/repos/acme-corp/backend-api/pulls/${number}` } } : {}) },
    repository: testRepository,
    sender: commenter,
  };
}

// =============================================================================
// Database Mock Data (corresponding to webhooks)
// =============================================================================

export const mockDbUsers = {
  author: {
    id: "user-author-uuid",
    githubId: testUsers.author.id,
    githubLogin: testUsers.author.login,
    bitbucketEmail: "john.developer@acme.com",
    slackUserId: "U_JOHN_DEV",
    displayName: "John Developer",
    notificationsMuted: false,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
  },

  reviewer1: {
    id: "user-reviewer1-uuid",
    githubId: testUsers.reviewer1.id,
    githubLogin: testUsers.reviewer1.login,
    bitbucketEmail: "sarah.reviewer@acme.com",
    slackUserId: "U_SARAH_REV",
    displayName: "Sarah Reviewer",
    notificationsMuted: false,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
  },

  reviewer2: {
    id: "user-reviewer2-uuid",
    githubId: testUsers.reviewer2.id,
    githubLogin: testUsers.reviewer2.login,
    bitbucketEmail: "mike.techlead@acme.com",
    slackUserId: "U_MIKE_TL",
    displayName: "Mike Tech Lead",
    notificationsMuted: false,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
  },

  reviewer3: {
    id: "user-reviewer3-uuid",
    githubId: testUsers.reviewer3.id,
    githubLogin: testUsers.reviewer3.login,
    bitbucketEmail: "emma.senior@acme.com",
    slackUserId: "U_EMMA_SR",
    displayName: "Emma Senior Dev",
    notificationsMuted: false,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
  },

  // User without Slack linked
  unlinkedUser: {
    id: "user-unlinked-uuid",
    githubId: testUsers.externalContributor.id,
    githubLogin: testUsers.externalContributor.login,
    bitbucketEmail: "alex.external@partner.com",
    slackUserId: null,
    displayName: "Alex External",
    notificationsMuted: false,
    createdAt: new Date("2024-01-15"),
    updatedAt: new Date("2024-01-15"),
  },
};

export const mockDbPRs = {
  openPR: {
    id: "pr-42-uuid",
    provider: "GITHUB" as const,
    bitbucketId: 42,
    repositorySlug: "backend-api",
    workspaceSlug: "acme-corp",
    title: "Add user authentication module",
    sourceBranch: "feature/user-auth",
    destBranch: "develop",
    state: "OPEN" as const,
    url: "https://github.com/acme-corp/backend-api/pull/42",
    authorId: mockDbUsers.author.id,
    createdAt: new Date("2024-01-10"),
    updatedAt: new Date("2024-01-10"),
  },

  hotfixPR: {
    id: "pr-99-uuid",
    provider: "GITHUB" as const,
    bitbucketId: 99,
    repositorySlug: "backend-api",
    workspaceSlug: "acme-corp",
    title: "Fix critical security vulnerability",
    sourceBranch: "hotfix/security-patch",
    destBranch: "main",
    state: "OPEN" as const,
    url: "https://github.com/acme-corp/backend-api/pull/99",
    authorId: mockDbUsers.author.id,
    createdAt: new Date("2024-01-12"),
    updatedAt: new Date("2024-01-12"),
  },
};

export const mockDbReviewers = {
  // PR 42 reviewers
  pr42Reviewer1: {
    id: "reviewer-42-1-uuid",
    pullRequestId: mockDbPRs.openPR.id,
    userId: mockDbUsers.reviewer1.id,
    status: "PENDING" as const,
    updatedAt: new Date("2024-01-10"),
  },

  pr42Reviewer2: {
    id: "reviewer-42-2-uuid",
    pullRequestId: mockDbPRs.openPR.id,
    userId: mockDbUsers.reviewer2.id,
    status: "PENDING" as const,
    updatedAt: new Date("2024-01-10"),
  },

  pr42Reviewer3: {
    id: "reviewer-42-3-uuid",
    pullRequestId: mockDbPRs.openPR.id,
    userId: mockDbUsers.reviewer3.id,
    status: "PENDING" as const,
    updatedAt: new Date("2024-01-10"),
  },
};

/**
 * Creates a PRWithReviewers mock object for service tests
 */
export function createPRWithReviewers(
  pr: typeof mockDbPRs.openPR,
  author: typeof mockDbUsers.author,
  reviewers: Array<{
    reviewer: typeof mockDbReviewers.pr42Reviewer1;
    user: typeof mockDbUsers.reviewer1;
  }>
) {
  return {
    ...pr,
    author: {
      displayName: author.displayName,
      slackUserId: author.slackUserId,
    },
    reviewers: reviewers.map(({ reviewer, user }) => ({
      ...reviewer,
      user: {
        displayName: user.displayName,
        slackUserId: user.slackUserId,
      },
    })),
  };
}
