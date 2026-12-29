export interface GitHubUser {
  id: number;
  login: string;
  type?: string;
}

export interface GitHubTeam {
  id: number;
  name: string;
  slug: string;
}

export interface GitHubRepository {
  name: string;
  full_name: string;
  owner: GitHubUser;
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  state: "open" | "closed";
  draft?: boolean;
  merged?: boolean;
  merged_at?: string | null;
  html_url: string;
  user: GitHubUser;
  assignees?: GitHubUser[];
  requested_reviewers?: GitHubUser[];
  requested_teams?: GitHubTeam[];
  head: { ref: string; sha: string };
  base: { ref: string; repo: GitHubRepository };
  created_at: string;
  updated_at: string;
}

export type GitHubReviewState = "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";

export interface GitHubReview {
  id: number;
  user: GitHubUser | null;
  state: GitHubReviewState | Lowercase<GitHubReviewState>;
  body?: string | null;
  submitted_at?: string;
}

export interface GitHubComment {
  id: number;
  user: GitHubUser;
  body?: string;
}

export interface GitHubPullRequestEvent {
  action: string;
  number: number;
  pull_request: GitHubPullRequest;
  repository: GitHubRepository;
  sender: GitHubUser;
  requested_reviewer?: GitHubUser;
  requested_team?: GitHubTeam;
}

export interface GitHubPullRequestReviewEvent {
  action: "submitted" | "edited" | "dismissed";
  review: GitHubReview;
  pull_request: GitHubPullRequest;
  repository: GitHubRepository;
  sender: GitHubUser;
}

export interface GitHubPullRequestReviewCommentEvent {
  action: "created" | "edited" | "deleted";
  comment: GitHubComment;
  pull_request: GitHubPullRequest;
  repository: GitHubRepository;
  sender: GitHubUser;
}

export interface GitHubIssueCommentEvent {
  action: "created" | "edited" | "deleted";
  comment: GitHubComment;
  issue: { number: number; pull_request?: { url: string } };
  repository: GitHubRepository;
  sender: GitHubUser;
}

export interface GitHubCommit {
  sha: string;
  commit: {
    message: string;
    author: { name: string; email: string; date: string } | null;
    committer?: { name: string; email: string; date: string } | null;
  };
  author: GitHubUser | null;
  parents: { sha: string }[];
}

export interface GitHubUserProfile extends GitHubUser {
  name: string | null;
  email: string | null;
}

export type ReviewerVerdict = "PENDING" | "APPROVED" | "CHANGES_REQUESTED";

export interface IncomingPullRequest {
  number: number;
  owner: string;
  repo: string;
  title: string;
  state: "OPEN" | "MERGED" | "DECLINED";
  isDraft: boolean;
  sourceBranch: string;
  destBranch: string;
  headSha: string;
  url: string;
  /** The first assignee, or whoever opened the PR when nobody is assigned. */
  author: GitHubUser;
  /** Human assignees; the tracker treats them as the PR's author. */
  assignees: GitHubUser[];
  reviewers: GitHubUser[];
  reviewerVerdicts?: { user: GitHubUser; status: ReviewerVerdict }[];
}
