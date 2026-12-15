import {
  REVIEWER_STATE_LABELS,
  formatAge,
  initials,
  type PRHeadlineState,
  type ReviewerState,
} from "../utils/review-state.js";
import type {
  ActivityEntry,
  ActivityFeed,
  Board,
  BoardPullRequest,
  BoardReviewer,
  PersonBoard,
  PersonLoad,
  PersonRef,
} from "../services/dashboard.service.js";
import type { Viewer } from "../auth/viewer.js";
import { isAdminSlackUser } from "../utils/admin.js";
import { DASHBOARD_STYLES } from "./dashboard.styles.js";
import { HURRY_GAME_SCRIPT, HURRY_GAME_STYLES } from "./hurry-game.js";

const STATE_TOKENS: Record<ReviewerState, string> = {
  AWAITING_FIRST_REVIEW: "wait",
  AWAITING_RE_REVIEW: "rere",
  CHANGES_REQUESTED: "stop",
  APPROVED: "ok",
};

const PR_STATE_TOKENS: Record<PRHeadlineState, string> = {
  BLOCKED: "stop",
  AWAITING_RE_REVIEW: "rere",
  AWAITING_FIRST_REVIEW: "wait",
  READY_TO_MERGE: "ok",
  NO_REVIEWERS: "muted",
};

const ICON_PATHS: Record<ReviewerState, string> = {
  AWAITING_FIRST_REVIEW:
    '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3.2 2"></path>',
  AWAITING_RE_REVIEW:
    '<path d="M21 12a9 9 0 1 1-3-6.7"></path><path d="M21 4v5h-5"></path>',
  CHANGES_REQUESTED: '<path d="M18 6 6 18M6 6l12 12"></path>',
  APPROVED: '<path d="M20 6 9 17l-5-5"></path>',
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTimestamp(value: Date): string {
  return `${value.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function icon(state: ReviewerState, size: number): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="var(--${STATE_TOKENS[state]})" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[state]}</svg>`;
}

function firstName(displayName: string): string {
  return displayName.trim().split(/\s+/)[0] ?? displayName;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function reviewerChip(reviewer: BoardReviewer): string {
  const token = STATE_TOKENS[reviewer.state];
  const notes = [
    reviewer.pendingCommitCount > 0 ? `${plural(reviewer.pendingCommitCount, "commit")} to review` : null,
    reviewer.newCommitCount > 0 ? `${plural(reviewer.newCommitCount, "new commit")} since their last review` : null,
  ].filter((note): note is string => note !== null);
  const label = [`${reviewer.displayName} — ${REVIEWER_STATE_LABELS[reviewer.state]}`, ...notes].join(" · ");
  const pending =
    reviewer.pendingCommitCount > 0 ? `<span class="chip-count chip-count-rere mono">${reviewer.pendingCommitCount}</span>` : "";
  const fresh = reviewer.newCommitCount > 0 ? `<span class="chip-count mono">+${reviewer.newCommitCount}</span>` : "";
  return `<span class="chip chip-${token}" title="${escapeHtml(label)}"><span class="avatar avatar-${token}">${escapeHtml(initials(reviewer.displayName))}</span>${icon(reviewer.state, 13)}${pending}${fresh}</span>`;
}

function reviewerOptions(pr: BoardPullRequest): string {
  return pr.reviewers
    .map((reviewer) => {
      const fresh = reviewer.newCommitCount > 0 ? `<span class="small muted">+${reviewer.newCommitCount} new since their review</span>` : "";
      return `<label class="rr-option"><input type="checkbox" name="reviewerIds" value="${escapeHtml(reviewer.userId)}"><span class="avatar avatar-plain">${escapeHtml(initials(reviewer.displayName))}</span>${escapeHtml(reviewer.displayName)}${fresh}</label>`;
    })
    .join("");
}

function requestCommitReviewControl(pr: BoardPullRequest, now: Date): string {
  const dialogId = `rr-${pr.id}`;
  const newestFirst = [...pr.commits].reverse();
  const total = newestFirst.length;
  const commitOptions = newestFirst
    .map((commit, index) => {
      const count = index + 1;
      const scope = count === total ? "whole branch" : count === 1 ? "latest commit only" : `last ${count} commits`;
      return `<label class="rr-commit"><input type="radio" name="fromHash" value="${escapeHtml(commit.hash)}" data-link="${escapeHtml(commit.linkToHead)}" data-count="${count}"${index === 0 ? " checked" : ""}><span class="rr-commit-body"><span class="rr-commit-line"><span class="mono muted">${escapeHtml(commit.shortHash)}</span><span class="rr-commit-summary">${escapeHtml(commit.summary)}</span></span><span class="small muted">${escapeHtml(commit.authorName)}, ${escapeHtml(formatAge(now.getTime() - commit.firstSeenAt.getTime()))} ago, ${escapeHtml(scope)}</span></span></label>`;
    })
    .join("");

  return `<button type="button" class="rr-trigger" data-rr-open="${dialogId}">Request re-review</button>
<dialog id="${dialogId}" class="rr-dialog rr-dialog-wide" data-rr-dialog data-pr-id="${escapeHtml(pr.id)}">
  <form class="rr-form" data-rr-form data-rr-mode="commits">
    <div class="rr-head">Request re-review <span class="mono muted">#${pr.bitbucketId}</span></div>
    <div class="caps muted">From which commit to the latest</div>
    <div class="rr-list rr-commits">${commitOptions}</div>
    <div class="small muted">Commits pushed later are added to the request until the reviewer marks it reviewed.</div>
    <div class="rr-link-row"><input class="rr-link mono" type="text" readonly data-rr-link value="${escapeHtml(newestFirst[0]!.linkToHead)}" aria-label="GitHub link to the selected commits"><button type="button" class="rr-cancel" data-rr-copy>Copy link</button></div>
    <div class="caps muted">Who should look at them</div>
    <label class="rr-option rr-all"><input type="checkbox" data-rr-all>Select all</label>
    <div class="rr-list">${reviewerOptions(pr)}</div>
    <div class="rr-error small" data-rr-error hidden>Select at least one reviewer.</div>
    <div class="rr-actions">
      <button type="button" class="rr-cancel" data-rr-cancel>Cancel</button>
      <button type="submit" class="rr-submit" data-rr-submit-label>Request review of 1 commit</button>
    </div>
  </form>
</dialog>`;
}

function requestReReviewControl(pr: BoardPullRequest, now: Date): string {
  if (pr.commits.length > 0) return requestCommitReviewControl(pr, now);

  const dialogId = `rr-${pr.id}`;
  const options = pr.reviewers
    .map(
      (reviewer) =>
        `<label class="rr-option"><input type="checkbox" name="reviewerIds" value="${escapeHtml(reviewer.userId)}"><span class="avatar avatar-plain">${escapeHtml(initials(reviewer.displayName))}</span>${escapeHtml(reviewer.displayName)}</label>`
    )
    .join("");

  return `<button type="button" class="rr-trigger" data-rr-open="${dialogId}">Request re-review</button>
<dialog id="${dialogId}" class="rr-dialog" data-rr-dialog data-pr-id="${escapeHtml(pr.id)}">
  <form class="rr-form" data-rr-form>
    <div class="rr-head">Request re-review <span class="mono muted">#${pr.bitbucketId}</span></div>
    <label class="rr-option rr-all"><input type="checkbox" data-rr-all>Select all</label>
    <div class="rr-list">${options}</div>
    <div class="rr-error small" data-rr-error hidden>Select at least one reviewer.</div>
    <div class="rr-actions">
      <button type="button" class="rr-cancel" data-rr-cancel>Cancel</button>
      <button type="submit" class="rr-submit">Request</button>
    </div>
  </form>
</dialog>`;
}

function markReReviewedControl(pr: BoardPullRequest, reviewer: BoardReviewer): string {
  const label =
    reviewer.pendingCommitCount > 0
      ? `Mark ${plural(reviewer.pendingCommitCount, "commit")} reviewed`
      : "I re-reviewed it";
  const open = reviewer.pendingCommitsLink
    ? `<a class="rr-trigger" href="${escapeHtml(reviewer.pendingCommitsLink)}" rel="noreferrer noopener" target="_blank">Open ${reviewer.pendingCommitCount === 1 ? "commit" : "commits"}</a>`
    : "";
  return `${open}<button type="button" class="rr-trigger" data-mark-re-reviewed data-pr-id="${escapeHtml(pr.id)}">${label}</button>`;
}

function aiReviewBadge(pr: BoardPullRequest): string {
  const review = pr.aiReview;
  if (review === null) return "";

  switch (review.status) {
    case "QUEUED":
      return `<span class="badge badge-rere" data-ai-review-pending title="Requested by ${escapeHtml(review.requestedByName)}">AI review queued</span>`;
    case "RUNNING":
      return `<span class="badge badge-rere" data-ai-review-pending title="Requested by ${escapeHtml(review.requestedByName)}">AI review running</span>`;
    case "COMPLETED":
      return `<span class="badge badge-ok" title="Posted on the pull request${review.finishedAt ? ` at ${escapeHtml(formatTimestamp(review.finishedAt))}` : ""}">AI reviewed</span>`;
    case "FAILED":
      return `<span class="badge badge-stop" title="${escapeHtml(review.error ?? "The review did not finish")}">AI review failed</span>`;
  }
}

function aiReviewControl(pr: BoardPullRequest): string {
  const label = pr.aiReview?.status === "FAILED" ? "Retry AI review" : "Request AI review";
  return `<button type="button" class="rr-trigger" data-ai-review data-pr-id="${escapeHtml(pr.id)}">${label}</button>`;
}

function canRequestAiReview(pr: BoardPullRequest): boolean {
  return pr.aiReviewEligible && (pr.aiReview === null || pr.aiReview.status === "FAILED");
}

const MAX_HURRY_LEVEL = 6;

function hurryBadge(pr: BoardPullRequest): string {
  return pr.hurry.count > 0
    ? `<span class="badge badge-hurry" title="Hurried ${pr.hurry.count} time${pr.hurry.count === 1 ? "" : "s"} ${pr.hurry.target === "AUTHOR" ? "since changes were requested" : "while waiting for review"}">Hurried ×${pr.hurry.count}</span>`
    : "";
}

function hurryControl(pr: BoardPullRequest, hurrierId: string | null): string {
  if (hurrierId === null || !pr.hurry.eligible || pr.hurry.targetIds.length === 0) return "";
  if (pr.hurry.targetIds.includes(hurrierId)) return "";

  if (pr.hurry.coolingDownUserIds.includes(hurrierId)) {
    return `<span class="hurry-cooling small">You hurried recently</span>`;
  }

  return `<button type="button" class="hurry-trigger" data-hurry data-pr-id="${escapeHtml(pr.id)}" data-pr-number="${pr.bitbucketId}" data-target="${pr.hurry.target === "AUTHOR" ? "author" : "reviewers"}" data-names="${escapeHtml(pr.waitingOn.map(firstName).join(", "))}" data-full-names="${escapeHtml(pr.waitingOn.join(", "))}">${pr.hurry.target === "AUTHOR" ? "Hurry up" : "Hurry reviewers"}</button>`;
}

function hurryRowClasses(pr: BoardPullRequest): string {
  if (pr.hurry.count === 0) return "";
  return pr.hurry.count >= MAX_HURRY_LEVEL ? " row-hurried row-hurry-max" : " row-hurried";
}

function hurryRowStyle(pr: BoardPullRequest): string {
  return pr.hurry.count > 0 ? ` style="--hurry:${pr.hurry.count}"` : "";
}

function owesViewerReview(pr: BoardPullRequest, viewerId: string | null): boolean {
  if (viewerId === null) return false;
  return pr.reviewers.some(
    (reviewer) =>
      reviewer.userId === viewerId &&
      (reviewer.state === "AWAITING_FIRST_REVIEW" || reviewer.state === "AWAITING_RE_REVIEW")
  );
}

interface PrRowOptions {
  authorControls?: boolean;
  adminControls?: boolean;
  viewerUserId?: string | null;
  hurrierId?: string | null;
  now?: Date;
}

function prRow(pr: BoardPullRequest, options: PrRowOptions = {}): string {
  const authorControls = options.authorControls ?? false;
  const viewerUserId = options.viewerUserId ?? null;
  const token = PR_STATE_TOKENS[pr.state];
  const titleCell = pr.url
    ? `<a href="${escapeHtml(pr.url)}" rel="noreferrer noopener" target="_blank">${escapeHtml(pr.title)}</a>`
    : escapeHtml(pr.title);

  const waiting =
    pr.state === "READY_TO_MERGE"
      ? "ready to merge"
      : pr.waitingOn.length > 0
        ? `on ${pr.waitingOn.map(firstName).join(", ")}`
        : "no reviewers assigned";

  const viewerReviewer = viewerUserId
    ? pr.reviewers.find((reviewer) => reviewer.userId === viewerUserId)
    : undefined;
  const showMarkReReviewed =
    viewerReviewer !== undefined &&
    (viewerReviewer.manualReReviewPending || viewerReviewer.pendingCommitCount > 0);
  const now = options.now ?? new Date();

  const yours = owesViewerReview(pr, options.hurrierId ?? viewerUserId) ? " row-yours" : "";

  return `<div class="row row-${token}${yours}${hurryRowClasses(pr)}"${hurryRowStyle(pr)}>
  <div class="row-main">
    <div class="row-title"><span class="mono muted">#${pr.bitbucketId}</span><span class="title">${titleCell}</span>${pr.stale ? '<span class="badge badge-wait">Stale</span>' : ""}${hurryBadge(pr)}${aiReviewBadge(pr)}</div>
    <div class="meta-line small"><span class="mono">${escapeHtml(pr.repositorySlug)}</span><span class="mono">${escapeHtml(pr.sourceBranch)} → ${escapeHtml(pr.destBranch)}</span></div>
  </div>
  <div class="row-author"><span class="avatar avatar-plain">${escapeHtml(initials(pr.authorName))}</span><span class="small">${escapeHtml(pr.authorName)}</span></div>
  <div class="row-reviewers">${pr.reviewers.map(reviewerChip).join("") || '<span class="small muted">none</span>'}</div>
  <div class="wait-cell">
    <span class="mono age age-${token}">${pr.state === "READY_TO_MERGE" ? "ready" : escapeHtml(formatAge(pr.ageMs))}</span>
    <span class="wait-note">${escapeHtml(waiting)}</span>
    ${authorControls && pr.reviewers.length > 0 ? requestReReviewControl(pr, now) : ""}
    ${(authorControls || options.adminControls) && canRequestAiReview(pr) ? aiReviewControl(pr) : ""}
    ${showMarkReReviewed ? markReReviewedControl(pr, viewerReviewer!) : ""}
    ${hurryControl(pr, options.hurrierId ?? null)}
  </div>
</div>`;
}

function loadBar(person: PersonLoad): string {
  const segments: [number, string][] = [
    [person.awaitingFirstReview, "wait"],
    [person.awaitingReReview, "rere"],
    [person.changesRequested, "stop"],
    [person.approved, "ok"],
  ];
  return segments
    .filter(([count]) => count > 0)
    .map(([count, token]) => `<i class="seg seg-${token}" style="flex-grow:${count}"></i>`)
    .join("");
}

function personCard(person: PersonLoad): string {
  const parts: string[] = [];
  if (person.awaitingFirstReview > 0) parts.push(`${person.awaitingFirstReview} waiting`);
  if (person.awaitingReReview > 0) parts.push(`${person.awaitingReReview} re-review`);
  if (person.changesRequested > 0) parts.push(`${person.changesRequested} blocking`);
  if (person.approved > 0) parts.push(`${person.approved} done`);

  return `<a class="person" href="/dashboard?person=${encodeURIComponent(person.userId)}">
  <div class="person-head"><span class="avatar avatar-plain">${escapeHtml(initials(person.displayName))}</span><span class="person-name">${escapeHtml(person.displayName)}</span><span class="mono person-count">${person.awaitingTotal}</span></div>
  <div class="bar">${loadBar(person)}</div>
  <div class="small muted">${escapeHtml(parts.join(", ")) || "nothing assigned"}</div>
</a>`;
}

function personPicker(
  people: PersonRef[],
  selectedId: string | null,
  viewerUserId: string | null,
  basePath: string = "/dashboard"
): string {
  const chips = people.map((person) => {
    const isViewer = person.userId === viewerUserId;
    const classes = `pick${person.userId === selectedId ? " pick-on" : ""}${isViewer ? " pick-you" : ""}`;
    const marker = isViewer ? '<span class="you-tag">you</span>' : "";
    return `<a class="${classes}" href="${basePath}?person=${encodeURIComponent(person.userId)}"${isViewer ? ' title="Confirmed by Slack sign-in"' : ""}><span class="avatar avatar-plain">${escapeHtml(initials(person.displayName))}</span>${escapeHtml(firstName(person.displayName))}${marker}</a>`;
  });

  return `<nav class="picker"><span class="caps muted">I am</span><a class="pick${selectedId === null ? " pick-on" : ""}" href="${basePath}">Everyone</a>${chips.join("")}</nav>`;
}

function slackMark(size: number): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 122.8 122.8" aria-hidden="true" focusable="false"><path d="M25.8 77.6a12.9 12.9 0 1 1-12.9-12.9h12.9v12.9zm6.5 0a12.9 12.9 0 0 1 25.8 0v32.3a12.9 12.9 0 0 1-25.8 0V77.6z" fill="#E01E5A"></path><path d="M45.2 25.8a12.9 12.9 0 1 1 12.9-12.9v12.9H45.2zm0 6.5a12.9 12.9 0 0 1 0 25.8H12.9a12.9 12.9 0 0 1 0-25.8h32.3z" fill="#36C5F0"></path><path d="M97 45.2a12.9 12.9 0 1 1 12.9 12.9H97V45.2zm-6.5 0a12.9 12.9 0 0 1-25.8 0V12.9a12.9 12.9 0 0 1 25.8 0v32.3z" fill="#2EB67D"></path><path d="M77.6 97a12.9 12.9 0 1 1-12.9 12.9V97h12.9zm0-6.5a12.9 12.9 0 0 1 0-25.8h32.3a12.9 12.9 0 0 1 0 25.8H77.6z" fill="#ECB22E"></path></svg>`;
}

function isLinkedAdmin(viewer: Viewer | null): boolean {
  return viewer !== null && viewer.userId !== null && isAdminSlackUser(viewer.slackUserId);
}

function authControls(viewer: Viewer | null): string {
  if (viewer === null) {
    return `<a class="signin" href="/auth/slack">${slackMark(15)}Sign in with Slack</a>`;
  }

  const label = `<span class="avatar avatar-plain">${escapeHtml(initials(viewer.displayName))}</span><span class="small">${escapeHtml(viewer.displayName)}</span>`;

  const identity =
    viewer.userId !== null
      ? `<a class="whoami" href="/dashboard?person=${encodeURIComponent(viewer.userId)}" title="Signed in with Slack">${label}<span class="you-tag">you</span></a>`
      : `<span class="whoami" title="Signed in with Slack">${label}<span class="badge badge-wait">Unlinked</span></span>`;

  return `${identity}<form class="signout-form" method="post" action="/auth/logout?returnTo=%2Fdashboard"><button type="submit" class="signout">Sign out</button></form>`;
}

function linkReviewBox(viewer: Viewer | null): string {
  if (viewer === null || viewer.userId === null) return "";

  return `<form class="link-box" data-link-form>
  <span class="caps muted">Reviewed from a link?</span>
  <input class="link-input mono" type="url" name="link" required placeholder="Paste a GitHub commit or PR commit-range link" aria-label="GitHub commit or pull request commit-range link">
  <button type="submit" class="rr-trigger">Mark reviewed</button>
  <span class="small link-result" data-link-result hidden></span>
</form>`;
}

function tabs(active: "board" | "activity", personId: string | null): string {
  const suffix = personId !== null ? `?person=${encodeURIComponent(personId)}` : "";
  return `<nav class="tabs">
  <a class="tab${active === "board" ? " tab-on" : ""}" href="/dashboard${suffix}">Board</a>
  <a class="tab${active === "activity" ? " tab-on" : ""}" href="/dashboard/activity${suffix}">Recent updates</a>
</nav>`;
}

function activityTimeAgo(entry: ActivityEntry, now: Date): string {
  return `${formatAge(now.getTime() - entry.createdAt.getTime())} ago`;
}

function activityRow(entry: ActivityEntry, now: Date): string {
  const prLink = entry.prUrl
    ? `<a href="${escapeHtml(entry.prUrl)}" rel="noreferrer noopener" target="_blank">#${entry.bitbucketId} ${escapeHtml(entry.prTitle)}</a>`
    : `<span class="mono">#${entry.bitbucketId}</span> ${escapeHtml(entry.prTitle)}`;

  return `<div class="activity-row">
  <div class="activity-main">
    <div class="activity-message">${escapeHtml(entry.message)}</div>
    <div class="meta-line small">${prLink}<span class="mono">${escapeHtml(entry.repositorySlug)}</span><span>${escapeHtml(activityTimeAgo(entry, now))}</span></div>
  </div>
</div>`;
}

function activityRailItem(entry: ActivityEntry, now: Date): string {
  return `<div class="activity-item">
  <div class="activity-item-body">
    <div class="small">${escapeHtml(entry.message)}</div>
    <div class="small muted">${escapeHtml(activityTimeAgo(entry, now))}</div>
  </div>
</div>`;
}

function countPill(token: string, count: number, label: string): string {
  return `<span class="pill pill-${token}"><span class="pill-count">${count}</span><span class="pill-label">${escapeHtml(label)}</span></span>`;
}

function emptyState(message: string): string {
  return `<div class="empty">${escapeHtml(message)}</div>`;
}

function legend(): string {
  const entries = (Object.keys(REVIEWER_STATE_LABELS) as ReviewerState[]).map(
    (state) =>
      `<span class="legend-item">${icon(state, 13)}<span class="small">${escapeHtml(REVIEWER_STATE_LABELS[state])}</span></span>`
  );
  return `<div class="legend">${entries.join("")}</div>`;
}

export function renderBoard(board: Board, viewer: Viewer | null = null): string {
  const rows =
    board.pullRequests.length > 0
      ? board.pullRequests
          .map((pr) =>
            prRow(pr, { hurrierId: viewer?.userId ?? null, adminControls: isLinkedAdmin(viewer) })
          )
          .join("")
      : emptyState("No open pull requests. Nothing is waiting on anyone.");

  const rail =
    board.people.length > 0
      ? board.people.map(personCard).join("")
      : emptyState("No reviewers assigned on any open PR.");

  return layout({
    heading: "Review floor",
    subheading: `${board.pullRequests.length} open pull request${board.pullRequests.length === 1 ? "" : "s"}`,
    picker: personPicker(board.everyone, null, viewer?.userId ?? null),
    tabs: tabs("board", null),
    pills: [
      countPill("stop", board.counts.BLOCKED, "Blocked"),
      countPill("rere", board.counts.AWAITING_RE_REVIEW, "Re-review"),
      countPill("wait", board.counts.AWAITING_FIRST_REVIEW, "Waiting"),
      countPill("ok", board.counts.READY_TO_MERGE, "Ready"),
    ].join(""),
    body: `<div class="split">
  <div class="main">
    <div class="head-row"><div>Pull request</div><div>Author</div><div>Reviewers</div><div class="right">Waiting</div></div>
    <div class="rows">${rows}</div>
    ${legend()}
  </div>
  <aside class="rail">
    <h2 class="rail-title">Load by person</h2>
    <div class="rail-list">${rail}</div>
    <div class="rail-note">Stale after ${board.staleDays} day${board.staleDays === 1 ? "" : "s"} without activity.</div>
  </aside>
</div>`,
    viewer,
    generatedAt: board.generatedAt,
  });
}

export function renderPersonBoard(
  person: PersonBoard,
  board: Board,
  activity: ActivityFeed,
  viewer: Viewer | null = null
): string {
  const isOwnProfile = viewer !== null && viewer.userId === person.userId;

  const section = (
    title: string,
    note: string,
    prs: BoardPullRequest[],
    fallback: string,
    authorControls: boolean = false,
    viewerUserIdForRow: string | null = null
  ): string =>
    `<section class="section">
  <div class="section-head"><h2 class="section-title">${escapeHtml(title)}</h2><span class="mono section-count">${prs.length}</span><span class="small muted">${escapeHtml(note)}</span></div>
  <div class="rows">${
    prs.length > 0
      ? prs
          .map((pr) =>
            prRow(pr, {
              authorControls,
              adminControls: isLinkedAdmin(viewer),
              viewerUserId: viewerUserIdForRow,
              hurrierId: viewer?.userId ?? null,
              now: board.generatedAt,
            })
          )
          .join("")
      : emptyState(fallback)
  }</div>
</section>`;

  const activityItems =
    activity.entries.length > 0
      ? activity.entries.map((entry) => activityRailItem(entry, board.generatedAt)).join("")
      : emptyState("No activity yet.");

  return layout({
    heading: person.displayName,
    badge: isOwnProfile ? "This is you" : "",
    subheading: `${person.toReview.length} review${person.toReview.length === 1 ? "" : "s"} waiting on you`,
    picker: personPicker(board.everyone, person.userId, viewer?.userId ?? null),
    tabs: tabs("board", person.userId),
    pills: "",
    body: `<div class="split">
  <div class="main">
    <div class="stack">
      ${section("Waiting on you", "your review is what these need next", person.toReview, "Nothing is waiting on your review.", false, isOwnProfile ? person.userId : null)}
      ${section("Your pull requests", "opened by you and still open", person.authored, "You have no open pull requests.", isOwnProfile)}
      ${section("Already reviewed", "you have responded, nothing needed from you", person.alreadyReviewed, "You have not reviewed any open PR yet.")}
      ${legend()}
    </div>
  </div>
  <aside class="rail">
    <h2 class="rail-title">Recent activity</h2>
    <div class="rail-list activity-list">${activityItems}</div>
    <a class="rail-note" href="/dashboard/activity?person=${encodeURIComponent(person.userId)}">View all activity</a>
  </aside>
</div>`,
    viewer,
    generatedAt: board.generatedAt,
  });
}

export function renderActivity(
  activity: ActivityFeed,
  board: Board,
  person: PersonRef | null,
  viewer: Viewer | null = null
): string {
  const rows =
    activity.entries.length > 0
      ? activity.entries.map((entry) => activityRow(entry, board.generatedAt)).join("")
      : emptyState(person ? "No activity yet for this person." : "No activity yet.");

  const loadMoreHref = `/dashboard/activity?limit=${activity.limit + 10}${person ? `&person=${encodeURIComponent(person.userId)}` : ""}`;
  const loadMore = activity.hasMore
    ? `<div class="load-more"><a class="pick" href="${loadMoreHref}">Load more</a></div>`
    : "";

  return layout({
    heading: person ? `Recent updates for ${person.displayName}` : "Recent updates",
    subheading: `${activity.entries.length} shown`,
    picker: personPicker(
      board.everyone,
      person?.userId ?? null,
      viewer?.userId ?? null,
      "/dashboard/activity"
    ),
    tabs: tabs("activity", person?.userId ?? null),
    pills: "",
    body: `<div class="stack">
  <div class="activity-list activity-list-wide">${rows}</div>
  ${loadMore}
</div>`,
    viewer,
    generatedAt: board.generatedAt,
  });
}

export function renderNotFound(message: string, viewer: Viewer | null = null): string {
  return renderMessage("Not found", message, viewer);
}

export function renderMessage(
  heading: string,
  message: string,
  viewer: Viewer | null = null
): string {
  return layout({
    heading,
    subheading: "",
    picker: "",
    tabs: "",
    pills: "",
    viewer,
    body: `<div class="stack">${emptyState(message)}<div><a class="pick" href="/dashboard">Back to the board</a></div></div>`,
    generatedAt: new Date(),
  });
}

export interface ConsentPageInput {
  requestToken: string;
  redirectHost: string;
  clientName: string | null;
  viewer: Viewer;
}

export function renderConsent(input: ConsentPageInput): string {
  const clientLine = input.clientName
    ? `<p class="small muted">The app calls itself “${escapeHtml(input.clientName)}”. Anyone can pick that name, so check the address above.</p>`
    : "";

  return layout({
    heading: "Connect Claude",
    subheading: "",
    picker: "",
    tabs: "",
    pills: "",
    viewer: input.viewer,
    body: `<div class="stack" style="max-width: 560px">
  <div>
    <p>An app at <strong class="mono">${escapeHtml(input.redirectHost)}</strong> wants to use PR Tracker as <strong>${escapeHtml(input.viewer.displayName)}</strong>.</p>
    ${clientLine}
    <p>It will be able to:</p>
    <ul>
      <li>see your review queue, your pull requests and their review status,</li>
      <li>mark pull requests as reviewed on your behalf,</li>
      <li>request re-reviews on your own pull requests (reviewers get a Slack message).</li>
    </ul>
    <p class="small muted">Only allow this if you just started connecting Claude (or another MCP client) yourself.</p>
  </div>
  <form method="post" action="/mcp-auth/consent" style="display: flex; gap: 10px">
    <input type="hidden" name="req" value="${escapeHtml(input.requestToken)}">
    <button type="submit" class="rr-cancel" name="decision" value="deny">Cancel</button>
    <button type="submit" class="rr-submit" name="decision" value="allow">Allow</button>
  </form>
</div>`,
    generatedAt: new Date(),
  });
}

export function renderSignInRequired(returnTo: string): string {
  const href = `/auth/slack?returnTo=${encodeURIComponent(returnTo)}`;

  return layout({
    heading: "PR Tracker",
    subheading: "",
    picker: "",
    tabs: "",
    pills: "",
    viewer: null,
    body: `<div class="stack" style="max-width: 560px">
  <div>
    <h2>Sign in to continue</h2>
    <p>PR Tracker shows the team's pull requests and reviews, so it is only open to people from our Slack workspace.</p>
    <p>Sign in with your Slack account; you will come straight back here.</p>
  </div>
  <div><a class="signin" href="${escapeHtml(href)}">${slackMark(18)}Sign in with Slack</a></div>
  <p class="small muted">No access after signing in? The admins are told automatically and can let you in.</p>
</div>`,
    generatedAt: new Date(),
  });
}

export function renderNoAccess(viewer: Viewer): string {
  return layout({
    heading: "PR Tracker",
    subheading: "",
    picker: "",
    tabs: "",
    pills: "",
    viewer,
    body: `<div class="stack" style="max-width: 560px">
  <div>
    <h2>No access yet</h2>
    <p>You signed in with Slack as <strong>${escapeHtml(viewer.displayName)}</strong>, but PR Tracker does not know this account yet.</p>
    <p>The admins have been told and can grant you access. You will get a Slack message when they do; then just reload this page.</p>
  </div>
</div>`,
    generatedAt: new Date(),
  });
}

interface LayoutInput {
  heading: string;
  badge?: string;
  subheading: string;
  picker: string;
  tabs: string;
  pills: string;
  body: string;
  viewer: Viewer | null;
  generatedAt: Date;
}

function layout(input: LayoutInput): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(input.heading)}, PR Tracker</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bungee&family=Familjen+Grotesk:wght@500;600&family=IBM+Plex+Mono:wght@400;600&family=IBM+Plex+Sans:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap">
<style>${DASHBOARD_STYLES}${HURRY_GAME_STYLES}</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-left"><a class="brand" href="/dashboard"><span class="mark"></span><span class="wordmark">PR Tracker</span></a>${input.tabs}</div>
  <div class="topbar-right">${authControls(input.viewer)}<button type="button" class="theme" data-theme-toggle aria-label="Toggle dark and light theme"><svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"></path></svg></button></div>
</header>
<section class="page-head">
  <div class="page-head-text"><div class="page-title-row"><h1 class="page-title">${escapeHtml(input.heading)}</h1>${input.badge ? `<span class="you-tag">${escapeHtml(input.badge)}</span>` : ""}</div>${input.subheading ? `<p class="page-sub">${escapeHtml(input.subheading)}</p>` : ""}</div>
  ${input.pills ? `<div class="counts">${input.pills}</div>` : ""}
</section>
${input.picker || input.viewer?.userId ? `<div class="toolbar">${input.picker}${linkReviewBox(input.viewer)}</div>` : ""}
<main>${input.body}</main>
<footer class="foot"><span class="mono">Updated ${escapeHtml(formatTimestamp(input.generatedAt))}</span><span>Read-only view of GitHub</span></footer>
<script>
(function () {
  var key = "pr-tracker-theme";
  var root = document.documentElement;
  var stored = null;
  try { stored = localStorage.getItem(key); } catch (error) { stored = null; }
  if (stored === "dark" || stored === "light") root.setAttribute("data-theme", stored);
  var button = document.querySelector("[data-theme-toggle]");
  if (!button) return;
  button.addEventListener("click", function () {
    var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    var current = root.getAttribute("data-theme") || (prefersDark ? "dark" : "light");
    var next = current === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try { localStorage.setItem(key, next); } catch (error) {}
  });
})();
(function () {
  if (document.querySelector("[data-ai-review-pending]")) {
    setTimeout(function () { window.location.reload(); }, 30000);
  }

  document.addEventListener("click", function (event) {
    var aiBtn = event.target.closest("[data-ai-review]");
    if (aiBtn) {
      var confirmed = window.confirm("Request an AI code review? It posts review comments on the pull request in GitHub, and each pull request gets one review.");
      if (!confirmed) return;
      aiBtn.disabled = true;
      aiBtn.textContent = "Requesting…";
      fetch("/dashboard/pr/" + aiBtn.getAttribute("data-pr-id") + "/request-ai-review", {
        method: "POST",
      })
        .then(function (response) {
          if (response.ok) {
            window.location.reload();
            return;
          }
          return response.json().catch(function () { return {}; }).then(function (body) {
            throw new Error(body.error || "request failed");
          });
        })
        .catch(function (error) {
          aiBtn.disabled = false;
          aiBtn.textContent = error.message || "Could not request. Try again.";
        });
      return;
    }

    var copyBtn = event.target.closest("[data-rr-copy]");
    if (copyBtn) {
      var linkInput = copyBtn.closest("form").querySelector("[data-rr-link]");
      var done = function () { copyBtn.textContent = "Copied"; setTimeout(function () { copyBtn.textContent = "Copy link"; }, 1500); };
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(linkInput.value).then(done, function () { linkInput.select(); document.execCommand("copy"); done(); });
      } else {
        linkInput.select();
        document.execCommand("copy");
        done();
      }
      return;
    }

    var pickBtn = event.target.closest("[data-link-pick]");
    if (pickBtn) {
      submitLink(pickBtn.closest("form"), pickBtn.getAttribute("data-link-pick"));
      return;
    }

    var markBtn = event.target.closest("[data-mark-re-reviewed]");
    if (markBtn) {
      markBtn.disabled = true;
      fetch("/dashboard/pr/" + markBtn.getAttribute("data-pr-id") + "/mark-re-reviewed", {
        method: "POST",
      })
        .then(function (response) {
          if (!response.ok) throw new Error("request failed");
          window.location.reload();
        })
        .catch(function () {
          markBtn.disabled = false;
          markBtn.textContent = "Could not update. Try again.";
        });
      return;
    }

    var opener = event.target.closest("[data-rr-open]");
    if (opener) {
      var dialog = document.getElementById(opener.getAttribute("data-rr-open"));
      if (dialog) dialog.showModal();
      return;
    }
    var cancel = event.target.closest("[data-rr-cancel]");
    if (cancel) {
      var openDialog = cancel.closest("dialog");
      if (openDialog) openDialog.close();
    }
  });

  function submitLink(form, pullRequestId) {
    var result = form.querySelector("[data-link-result]");
    var input = form.querySelector('input[name="link"]');
    result.hidden = false;
    result.className = "small link-result";
    result.textContent = "Checking…";
    fetch("/dashboard/mark-reviewed-by-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link: input.value, pullRequestId: pullRequestId || undefined }),
    })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (body) {
          if (response.ok) {
            result.className = "small link-result link-ok";
            result.textContent = "Marked " + body.reviewed + " commit" + (body.reviewed === 1 ? "" : "s") + " on #" + body.bitbucketId + " as reviewed" + (body.remaining > 0 ? ", " + body.remaining + " still requested from you" : "") + ".";
            input.value = "";
            setTimeout(function () { window.location.reload(); }, 1500);
            return;
          }
          result.className = "small link-result link-error";
          result.textContent = body.error || "Could not mark that link.";
          if (response.status === 409 && body.candidates) {
            body.candidates.forEach(function (candidate) {
              var choice = document.createElement("button");
              choice.type = "button";
              choice.className = "rr-trigger";
              choice.setAttribute("data-link-pick", candidate.id);
              choice.textContent = "#" + candidate.bitbucketId + " " + candidate.title;
              result.appendChild(document.createTextNode(" "));
              result.appendChild(choice);
            });
          }
        });
      })
      .catch(function () {
        result.className = "small link-result link-error";
        result.textContent = "Could not reach the tracker. Try again.";
      });
  }

  function syncCommitPicker(form) {
    var picked = form.querySelector('input[name="fromHash"]:checked');
    if (!picked) return;
    form.querySelector("[data-rr-link]").value = picked.getAttribute("data-link");
    var count = Number(picked.getAttribute("data-count"));
    form.querySelector("[data-rr-submit-label]").textContent = "Request review of " + count + " commit" + (count === 1 ? "" : "s");
    var reached = false;
    form.querySelectorAll(".rr-commit").forEach(function (row) {
      var radio = row.querySelector("input");
      row.classList.toggle("rr-commit-on", !reached);
      if (radio === picked) reached = true;
    });
  }

  document.querySelectorAll('[data-rr-mode="commits"]').forEach(syncCommitPicker);

  document.addEventListener("change", function (event) {
    if (event.target.matches('input[name="fromHash"]')) {
      syncCommitPicker(event.target.closest("form"));
      return;
    }
    if (!event.target.matches("[data-rr-all]")) return;
    var dialog = event.target.closest("dialog");
    if (!dialog) return;
    var boxes = dialog.querySelectorAll('input[name="reviewerIds"]');
    boxes.forEach(function (box) { box.checked = event.target.checked; });
  });

  document.addEventListener("submit", function (event) {
    var linkForm = event.target.closest("[data-link-form]");
    if (linkForm) {
      event.preventDefault();
      submitLink(linkForm, null);
      return;
    }

    var form = event.target.closest("[data-rr-form]");
    if (!form) return;
    event.preventDefault();

    var dialog = form.closest("dialog");
    var errorEl = form.querySelector("[data-rr-error]");
    var ids = Array.prototype.slice
      .call(form.querySelectorAll('input[name="reviewerIds"]:checked'))
      .map(function (input) { return input.value; });

    if (ids.length === 0) {
      errorEl.hidden = false;
      return;
    }
    errorEl.hidden = true;

    var picked = form.querySelector('input[name="fromHash"]:checked');
    var endpoint = picked ? "/request-commit-review" : "/request-re-review";
    var payload = picked ? { reviewerIds: ids, fromHash: picked.value } : { reviewerIds: ids };

    fetch("/dashboard/pr/" + dialog.getAttribute("data-pr-id") + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
      .then(function (response) {
        if (!response.ok) throw new Error("request failed");
        window.location.reload();
      })
      .catch(function () {
        errorEl.textContent = "Could not request re-review. Try again.";
        errorEl.hidden = false;
      });
  });
})();
</script>
${input.viewer?.userId ? `<script>${HURRY_GAME_SCRIPT}</script>` : ""}
</body>
</html>`;
}
