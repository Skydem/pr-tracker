import type {
  GitHubPullRequest,
  GitHubReview,
  GitHubUser,
  IncomingPullRequest,
  ReviewerVerdict,
} from "../types/github.types.js";

export function isBot(user: GitHubUser | null | undefined): boolean {
  if (!user) return true;
  return user.type === "Bot" || user.login.endsWith("[bot]");
}

export function toIncomingPullRequest(
  pr: GitHubPullRequest,
  reviews?: GitHubReview[],
  teamReviewers: GitHubUser[] = []
): IncomingPullRequest {
  // The PR's author is left out later, against the author stored in the tracker:
  // after the Bitbucket migration the GitHub opener is not always the real author.
  const requested = (pr.requested_reviewers ?? []).filter((user) => !isBot(user));
  const reviewerVerdicts = reviews ? verdictsFromReviews(reviews) : undefined;
  const reviewers = uniqueUsers([
    ...requested,
    ...(reviewerVerdicts ?? []).map((verdict) => verdict.user),
    ...teamReviewers,
  ]);
  const requestedIds = new Set(requested.map((user) => user.id));
  const assignees = (pr.assignees ?? []).filter((user) => !isBot(user));

  return {
    number: pr.number,
    owner: pr.base.repo.owner.login,
    repo: pr.base.repo.name,
    title: pr.title,
    state: pr.state === "open" ? "OPEN" : pr.merged || pr.merged_at ? "MERGED" : "DECLINED",
    isDraft: pr.draft ?? false,
    sourceBranch: pr.head.ref,
    destBranch: pr.base.ref,
    headSha: pr.head.sha,
    url: pr.html_url,
    author: assignees[0] ?? pr.user,
    assignees,
    reviewers,
    reviewerVerdicts: reviewerVerdicts?.map((verdict) =>
      requestedIds.has(verdict.user.id) ? { user: verdict.user, status: "PENDING" as const } : verdict
    ),
  };
}

export function verdictFromReviewState(state: string): ReviewerVerdict | null {
  switch (state.toUpperCase()) {
    case "APPROVED":
      return "APPROVED";
    case "CHANGES_REQUESTED":
      return "CHANGES_REQUESTED";
    case "DISMISSED":
      return "PENDING";
    default:
      return null;
  }
}

function verdictsFromReviews(reviews: GitHubReview[]): { user: GitHubUser; status: ReviewerVerdict }[] {
  const latest = new Map<number, { user: GitHubUser; status: ReviewerVerdict }>();

  const chronological = [...reviews].sort((a, b) =>
    (a.submitted_at ?? "").localeCompare(b.submitted_at ?? "")
  );

  for (const review of chronological) {
    if (!review.user || isBot(review.user)) continue;
    const status = verdictFromReviewState(review.state);
    if (status === null) continue;
    latest.set(review.user.id, { user: review.user, status });
  }

  return [...latest.values()];
}

function uniqueUsers(users: GitHubUser[]): GitHubUser[] {
  return [...new Map(users.map((user) => [user.id, user])).values()];
}
