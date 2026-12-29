# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev          # Development with hot reload (tsx watch)
npm run build        # Compile TypeScript to dist/
npm start            # Run compiled app (production)
npm test             # Run all tests
npm run test:watch   # Run tests in watch mode
npm run test:coverage # Run tests with coverage report

# Database
npm run db:generate  # Generate Prisma client after schema changes
npm run db:push      # Push schema changes (dev only, no migration)

# One-off: close the PRs left open on Bitbucket when the team moved to GitHub
npm run close:bitbucket-prs -- --dry-run    # Preview
npm run close:bitbucket-prs                 # Mark them DECLINED

# One-off: log "Comment" reviews submitted on open GitHub PRs before PR_REVIEW_COMMENTED existed
npm run backfill:comment-reviews -- --dry-run

# Docker
docker compose up -d    # Start PostgreSQL + app
docker compose logs app # View app logs

# Deployment (production runs in this directory)
./deploy.sh          # Rebuild, push schema, restart app
```

Run a single test file:
```bash
npx vitest run tests/user.service.test.ts
```

## Architecture

PR Tracker receives GitHub webhooks, logs events to PostgreSQL, sends Slack DM notifications, and serves a read-only web dashboard.

### Request Flow

```
GitHub Webhook → /webhooks/github → github.handler.ts → github/pull-request.ts (payload → IncomingPullRequest)
                                              ↓
                                         pr.service.ts → Database (Prisma)
                                              ↓
                                    notification.service.ts → slack.service.ts → Slack DMs

Slack Command → /slack/events → commands/*.command.ts → pr.service.ts → Response

Browser → /dashboard → dashboard.router.ts → dashboard.service.ts → Database (Prisma)
                                                   ↓
                                            dashboard.view.ts → server-rendered HTML
```

### Key Services

- **UserService** (`src/services/user.service.ts`): Maps GitHub users (`githubId`, `githubLogin`) to tracker users and Slack. `findOrCreateGithubUser`: known `githubId` → that user; a user an admin pre-linked by `githubLogin` (`/pr admin link-github`) → bind the id; otherwise read the GitHub profile name (needs `GITHUB_TOKEN`) and attach the account to an existing user without a GitHub link by email, exact name/login or fuzzy name (≥0.8) — this is how the Bitbucket-era users (with their Slack link, mute and watcher flags) carry over; else create a user and fuzzy-match Slack. `rememberEmail` stores commit emails (not `@users.noreply.github.com`) and tries Slack `lookupByEmail`. Concurrent webhooks racing to create the same user are resolved on P2002.
- **PRService** (`src/services/pr.service.ts`): CRUD for pull requests and reviewers. Tracks reviewer status (PENDING/APPROVED/CHANGES_REQUESTED).
- **NotificationService** (`src/services/notification.service.ts`): Determines who to notify based on event type. Also notifies "watchers" (observers who receive all PR created/approved events).
- **SlackService** (`src/services/slack.service.ts`): Builds Block Kit messages and sends DMs.
- **DashboardService** (`src/services/dashboard.service.ts`): Builds the board of open PRs — per-reviewer states, per-PR headline state, "waiting on" lists, per-person review load, and staleness. Read-only; no writes.

### Dashboard

Server-rendered HTML at `/dashboard` (`/` redirects there). No client-side framework, no JS bundle — `dashboard.view.ts` returns an HTML string with inlined CSS from `dashboard.styles.ts`.

- `src/dashboard/dashboard.router.ts` - Single `GET /` route. `?person=<userId>` renders a per-person board (to review / authored / already reviewed); missing user → 404.
- `src/dashboard/dashboard.view.ts` - Renders board, person board, and error pages.
- `src/dashboard/dashboard.styles.ts` - The stylesheet, exported as `DASHBOARD_STYLES`.
- `src/utils/review-state.ts` - Shared state vocabulary and derivation, plus display helpers (`formatAge`, `initials`).

**State vocabulary** (`review-state.ts`): reviewer states are `AWAITING_FIRST_REVIEW`, `AWAITING_RE_REVIEW`, `CHANGES_REQUESTED`, `APPROVED`.

`deriveReviewerState` derives a reviewer's state from our own `PREvent` log, not from the stored GitHub status. This is deliberate: a `CHANGES_REQUESTED` review stays on GitHub after new commits land, so trusting it would pin a reviewer to a verdict they gave against code the author has since replaced.

Three rules, and the asymmetry between the first two is intentional:

- **`CHANGES_REQUESTED` is stale once the author pushes** → `AWAITING_RE_REVIEW`. The reviewer asked for changes, the changes arrived, the ball is back in their court.
- **`APPROVED` is terminal** unless someone explicitly asks for a re-review: a commit request (see Commit Review below), the tracker's whole-PR re-review request, or a GitHub re-request (`PR_RE_REVIEW_REQUESTED`). A push never revokes it, and neither does GitHub dismissing the approval: our rulesets dismiss stale approvals on every push, so a `dismissed` webhook for a reviewer stored as `APPROVED` is ignored. The new commits show as "+N new" instead, as on Bitbucket. Someone who approved has signed off and stopped caring; dragging them back would flood the board with re-reviews every time a branch is rebased. Note that a rebase changes commit hashes without changing content, so a hash-based rule would otherwise invalidate approvals for no reason.
- **Reviewing without a verdict hands the PR back to the author**: a review submitted as "Comment" (`PR_REVIEW_COMMENTED`), any comment on the PR by that reviewer (`PR_COMMENT_ADDED`, conversation or inline), or commits marked reviewed in the tracker (`PR_COMMITS_REVIEWED`). It acts like `CHANGES_REQUESTED` from its own time, even when the stored status is `PENDING` (the next push or re-review request makes it a re-review again), for a first review too. It does not override an approval unless a re-review was requested after that approval; a later approve/request changes overrides it.

The stored `PRReviewer.status` is only a fallback for reviewers with no logged verdict (PRs imported before the tracker ran), plus the `PENDING` case: after `CHANGES_REQUESTED` it counts as a re-review; after `APPROVED` only when a `PR_RE_REVIEW_REQUESTED` for that reviewer follows the approval.

PR headline state (`derivePRState`) is the worst reviewer state, in priority order `BLOCKED` > `AWAITING_RE_REVIEW` > `AWAITING_FIRST_REVIEW` > `READY_TO_MERGE`, or `NO_REVIEWERS` when there are none. That order also drives board sorting, with older PRs first within a state.

Staleness is measured from when the PR's headline state actually began, not from the last activity by anyone on the PR — a reviewer who hasn't reviewed yet has been waiting since the PR was opened even if someone else approved since, and a `BLOCKED` PR has been waiting on the author since the oldest outstanding `CHANGES_REQUESTED` verdict, not since a later approval from a different reviewer. `deriveReviewerStateSince` (`review-state.ts`) derives each reviewer's own wait-start the same way `deriveReviewerState` derives their state (PR creation for a first review, the push or manual re-review request that invalidated a verdict for a re-review, the verdict itself for changes requested); `DashboardService.stateSince` then takes the earliest such timestamp among the reviewers driving the headline state. Thresholded by `DASHBOARD_STALE_DAYS` (default 3); `READY_TO_MERGE` PRs are never marked stale.

### Dashboard Sign-In

The dashboard and `/api` sit behind an auth wall (`requireAccess` in `src/auth/session.ts`). The sign-in is "Sign in with Slack" (OpenID Connect).
- **Who gets in**: only Slack accounts that map to a tracker `User`. Signed-out browsers get a "Sign in to continue" page (401) whose Slack button returns them to the page they asked for; API calls get 401 JSON. A known Slack account with no `User` gets a 403 "no access yet" page.
- **Not configured**: with `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` or `SESSION_SECRET` unset, the wall fails closed (503).
- **Public routes**: `/webhooks/github` (HMAC), `/health`, `/auth/*`, the OAuth/MCP endpoints (`/mcp` has its own bearer auth) and `/mcp-auth`.
- **Workspace check**: sign-in is limited to our workspace, taken from `SLACK_TEAM_ID` or else read once from the bot token (`slackService.workspaceTeamId`). If it is unknown, sign-in fails closed.
- **Admin alerts** (`src/auth/access-alerts.ts`): every failed sign-in DMs each `SLACK_ADMIN_USER_ID` admin with the IP (`CF-Connecting-IP`) and user agent, deduplicated per person or IP for 15 minutes. The failures covered are: cancelled on Slack, missing/expired/forged state, another workspace, a Slack error, and an unknown Slack account.
- **Granting access**: for an unknown account (e.g. management who do not code), the DM has a **Grant access** button (admins only). It calls `userService.grantAccess`, which reuses a user matched by Slack id, email or an exact unlinked display name, and otherwise creates a plain `User`. The person then gets a DM. `/pr admin allow @user` does the same ahead of time.

- `src/auth/auth.router.ts` - `GET /auth/slack` (redirect to Slack), `GET /auth/slack/callback` (code exchange), `POST /auth/logout`, `GET /auth/me`.
- `src/auth/slack-oidc.ts` - authorize URL, `openid.connect.token` exchange, `id_token` claim checks (issuer, audience, expiry, nonce).
- `src/auth/session.ts` - signed session cookie, OAuth state cookie, `attachViewer` middleware, `requireViewer` guard for authenticated endpoints.
- `src/auth/signed-token.ts` - HMAC-SHA256 signing shared by the session, the OAuth state and the MCP authorize request.

The session is a signed (not encrypted) cookie holding `userId`, `slackUserId` and expiry — no server-side session store. The `id_token` signature is not verified because it arrives over TLS from a direct server-to-server code exchange. CSRF on the callback is covered by a one-shot `nonce` held in both the state token and its own cookie; `SameSite=Lax` covers the action endpoints.

A Slack account maps to a `User` by `slackUserId`, falling back to a case-insensitive `bitbucketEmail` (the user's email, column name kept from Bitbucket) match on a user that has no Slack link yet. No match means signed in but unlinked: the board says so and `requireViewer` returns 403.

### MCP Server (Claude connector)

A remote MCP server lets people ask Claude about their reviews without installing anything: `claude mcp add --transport http pr-tracker https://pr.torbust.work/mcp` (then `/mcp` → Authenticate), or a claude.ai custom connector with the same URL. It is mounted only when `PUBLIC_URL`, `SESSION_SECRET` and the Slack sign-in client are configured (`mountMcp` in `src/mcp/index.ts`).

- **Auth**: pr-tracker is its own OAuth 2.1 authorization server, built on `@modelcontextprotocol/sdk`'s `mcpAuthRouter`. It serves `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp`, `/authorize`, `/token`, `/register` (open dynamic client registration) and `/revoke`, and requires PKCE S256.
  - `/authorize` redirects to `/mcp-auth/consent` (`src/mcp/consent.router.ts`). That page uses the normal Slack sign-in, then shows an Allow/Cancel page (no framing, the redirect host shown prominently).
  - Unlinked Slack accounts are refused.
- **Storage** (`src/mcp/oauth-provider.ts`):
  - `OAuthClient`, `OAuthCode` (10 min, single use) and `OAuthToken` (access 1 h, refresh 90 days). Codes and tokens are stored only as sha256 hashes.
  - A refresh rotates the token, and the previous refresh token stays valid for 60 s for parallel refreshes.
  - `resource` (RFC 8707) is checked only when the client sent it.
  - The rows cascade-delete with their `User`, so `/pr admin merge` keeps working; the merged person reconnects.
  - The pending authorize request is a signed token (`SESSION_SECRET`, `typ: "mcp-authorization"`). Because several token types share that secret, `readSession` accepts a cookie only if it has the session payload's shape.
- **Endpoint**: `POST /mcp` is Streamable HTTP, stateless (a new `McpServer` per request), behind `requireBearerAuth`. The acting user is always `authInfo.extra.userId`, never a tool argument.
- **Tools** (`src/mcp/server.ts`, logic in `src/mcp/tools.ts`):
  - `my_reviews`: person board `toReview`, with the re-review commits and diff link.
  - `my_pull_requests`
  - `pull_request_status {number, repo?}`: OPEN GitHub PRs only; lists commits oldest first.
  - `mark_reviewed {number, repo?, link?}`: `markAllPendingReviewed` / `markLinkReviewed`.
  - `request_re_review {number, repo?, from_commit?, reviewers?}`: the author only. It calls `requestWholeReReview`, or syncs commits and then `requestCommitReview` from the commit matching the hash prefix. Reviewer names must be reviewers of that PR.
- **Rate limiting**: the SDK's rate limits key on `CF-Connecting-IP`.

### AI Code Review

"Request AI review" appears on a signed-in author's own open PRs (person board → "Your pull requests") and, for admins (`SLACK_ADMIN_USER_ID`, comma-separated Slack user IDs), on every open PR on any board, but only for PRs in the one repo the feature is scoped to (`AI_REVIEW_REPOSITORY_SLUG`) — PRs from any other tracked repo never show the button, since the checkout mounted into the container is a single repo's working tree. It runs the Claude Code review plugin kept in `ai-review/code-review-github` (baked into the image) headless from the reviewed repo's checkout, and the command itself posts each finding as an inline GitHub review comment on the line it concerns (a single general comment only when nothing is found). Comment wording follows the plugin's `review-comment-style` skill (`skills/review-comment-style/SKILL.md`): one short, human-sounding paragraph per finding (problem, cause, fix; at most 90 words, no title line). Each PR gets exactly one review: a `COMPLETED` review can never be re-run, only a `FAILED` one can be retried. The review reads code only: its only shell access is the `gh` CLI scoped to that one PR, so it cannot run tests, linters or builds.

- `src/services/ai-review.service.ts` - `request()` (author or admin via `asAdmin`, one-per-PR guard via the unique `AiReview.pullRequestId`, repo-scoped via `isEnabledFor(repositorySlug)`), an in-process sequential queue, `recoverInterrupted()` at startup (rows left `QUEUED`/`RUNNING` by a restart become `FAILED`). Enabled only when `AI_REVIEW_REPO_PATH` and a GitHub token are set.
- `src/services/ai-review-runner.ts` - Spawns `claude --print --model opus --effort medium --plugin-dir ai-review/code-review-github --strict-mcp-config ... "/code-review-github:code-review <owner>/<repo>/<number>"` with `cwd` = the repo checkout and `GH_TOKEN` = `AI_REVIEW_GITHUB_TOKEN` (fallback `GITHUB_TOKEN`), parses the JSON result. The model is always Opus at medium effort; both are passed as CLI flags so the mounted `~/.claude/settings.json` (`effortLevel`, model) cannot override them. `--allowedTools` is built per PR: read tools plus `Bash(gh pr view N --repo o/r:*)`, `Bash(gh pr diff N --repo o/r:*)`, `Bash(gh api repos/o/r/pulls/N…:*)` and `Bash(gh api repos/o/r/issues/N/comments:*)`; anything else (e.g. `gh api user`) is denied in headless mode (verified). Comments are posted with `gh api … --method POST -f … -F line=…`; a JSON heredoc is rejected by Claude Code's command validator ("brace with quote character"), so the command prompt forbids it.
- `POST /dashboard/pr/:prId/request-ai-review` (`requireViewer`) → 202, or 403 neither author nor admin / 409 already reviewed or running / 503 not configured (includes PRs outside `AI_REVIEW_REPOSITORY_SLUG`).
- `AiReview` model: status `QUEUED` → `RUNNING` → `COMPLETED` | `FAILED`, plus `summary` (Claude's final message), `error`, `costUsd`. Events `PR_AI_REVIEW_REQUESTED` / `PR_AI_REVIEW_COMPLETED` / `PR_AI_REVIEW_FAILED` feed the activity rail; the author gets a Slack DM when the review finishes.
- Config: `AI_REVIEW_REPO_PATH` enables the feature (checkout of the reviewed repo, gitignored under `repos/`; the review runs from it to load its skills/CLAUDE.md files; it need not be a git clone, `gh` always gets `--repo`). `AI_REVIEW_REPOSITORY_SLUG` is the single `PullRequest.repositorySlug` (GitHub repo name) the feature applies to, matched case-insensitively — a mismatch behaves exactly like the feature being unconfigured (button hidden, `request()` returns `NOT_CONFIGURED`). Optional `AI_REVIEW_PLUGIN_PATH`, `AI_REVIEW_COMMAND`, `AI_REVIEW_CLAUDE_BIN`, `AI_REVIEW_GITHUB_TOKEN`, `AI_REVIEW_TIMEOUT_MINUTES` (default 30).
- Docker: the image installs the Claude Code CLI and a pinned `gh` (`GH_CLI_VERSION`), runs as the host uid (`APP_UID`/`APP_GID`) and mounts `~/.claude` (OAuth credentials, settings, project memory) at `/home/app/.claude` with `CLAUDE_CONFIG_DIR` pointing there; the repo checkout is mounted at the same absolute path as on the host so Claude's per-project memory matches.

### Hurry Up

A signed-in developer can hurry whoever a PR is waiting on, once the PR has sat in its current headline state for at least `DASHBOARD_HURRY_AFTER_HOURS` (default 24):

- `BLOCKED` (changes requested, no push since) → "Hurry up" pings the **author** (`PR_HURRIED`).
- `AWAITING_FIRST_REVIEW` / `AWAITING_RE_REVIEW` → "Hurry reviewers" pings only the reviewers who still owe a review (`PR_REVIEWERS_HURRIED`), typically used by the author.

`BoardPullRequest.hurry.target` / `targetIds` say who would be pinged; the button shows for every signed-in viewer who is not one of the targets. It opens a full-screen mash game: Space/Enter (or tapping the circle) grows it, it shrinks when you stop, and it only reaches the border at a sustained ~7 presses/second within 15 seconds. Winning posts the hurry; losing sends nothing.

- `src/dashboard/hurry-game.ts` - The game (`HURRY_GAME_SCRIPT`, inlined only for signed-in linked viewers) and the styles for the button, badge and growing cards (`HURRY_GAME_STYLES`). The tuning constants at the top of the script set the difficulty.
- `src/services/hurry.service.ts` - `hurry()` checks the PR via `DashboardService.getPullRequest` (open, hurryable, you are not a target, not cooling down) and logs the event matching the target. There is no separate model; hurries live in the event log.
- `POST /dashboard/pr/:prId/hurry` (`requireViewer`) → `{ ok, count }` and a Slack DM to each target (`NotificationService.notifyOnHurry`, mute respected), or 403 you are a target / 404 / 409 not hurryable / 429 cooling down (`DASHBOARD_HURRY_COOLDOWN_MINUTES`, default 60, per person per PR).
- `BoardPullRequest.hurry.count` counts both hurry events since the PR's current headline state began. The card grows with that count (capped at 6 levels) and shrinks back as soon as the state changes (author pushes, a reviewer responds so the PR moves on). The game itself runs client-side, so the server cannot tell whether someone actually mashed; it only enforces eligibility and the cooldown.

### Commit Review

Every PR's commit list is stored (`PRCommit`), so an author can ask for a re-review of just the commits that changed instead of the whole PR, and reviewers can mark those commits reviewed.

- **Sync**: `CommitService.syncCommits` fetches `GET /repos/{o}/{r}/pulls/{n}/commits` (oldest first, capped at 250 by GitHub; needs `GITHUB_TOKEN`) on every `pull_request` opened/synchronize/edited/... webhook and, at startup, for every open GitHub PR with no stored commits (`backfillOpenPullRequests`). Only `provider = GITHUB` PRs are ever synced. `authorRaw` is built as `Name <email>` from the commit's git author. Commits that disappear (rebase, force-push) get `removedAt`; they are never deleted.
- **Rebase-proof identity**: `patchKey` = sha1 of author email + trimmed message + occurrence index among identical author/message pairs (`patchKeys` in `src/utils/commit-links.ts`). A rebased commit keeps its key, so review marks and `firstSeenAt` carry over; a second "[SHIP-1] fixes" pushed later gets a new index and counts as new. An amended message counts as a new commit.
- **`firstSeenAt`**: the commit date on a PR's first sync (so backfilled history is not "new"), the sync time afterwards (local commit dates predate the push).
- **Request**: the author picks a start commit (to the latest) and reviewers in the person-board dialog → `POST /dashboard/pr/:prId/request-commit-review` `{ reviewerIds, fromHash }` → `CommitReviewMark` rows `REQUESTED` per reviewer × patchKey, one `PR_COMMIT_REVIEW_REQUESTED` event per reviewer, Slack DM with the commit list, GitHub link and a **Mark reviewed** button. Requests accumulate: asking for 1–3 and later 4–6 leaves 1–6 pending. PRs without stored commits fall back to the whole-PR `request-re-review`.
- **Requests are open-ended ("from this commit to the latest")**: while a reviewer has any `REQUESTED` commit still in the PR, every genuinely new commit a sync finds (not a rebased one, not on a PR's first sync) is added to their request (`extendOpenRequests`, same requester), and `handlePRUpdated` DMs them via `notifyReviewersOnRequestExtended`. Once they have marked everything reviewed the request is closed; later pushes only show as "+N new" until the author requests again.
- **`/pr review <link> [pr-number]`** (author only, `review.command.ts`): resolves the link, takes its **oldest** commit as the start and requests from there to the latest. It answers with an ephemeral message (commit list, reviewer checkboxes, or a multi-select above 10 reviewers, plus **Request review** / **Cancel**). The submit button's value carries `{ pullRequestId, link }`; the link is resolved again on submit. A commit in several PRs resolves to the caller's own PR when exactly one is theirs.
- **State**: any `REQUESTED` mark on a commit still in the PR puts a reviewer who has reviewed before in `AWAITING_RE_REVIEW` (since the earliest request), overriding `APPROVED`/`CHANGES_REQUESTED`; once none remain, the previous verdict applies again. Someone who never reviewed stays `AWAITING_FIRST_REVIEW`.
- **Mark reviewed** (`CommitService.markReviewed`, flows in `commit-review.flow.ts` also DM the author with what is left): dashboard "Mark N commits reviewed" (`mark-re-reviewed`, also clears the legacy whole-PR request), the Slack button (`mark_commits_reviewed` action), `/pr reviewed <link> [pr-number]`, or the "Reviewed from a link?" box (`POST /dashboard/mark-reviewed-by-link` `{ link, pullRequestId? }`, 409 with `candidates` when ambiguous). Approving or requesting changes on GitHub also resolves that reviewer's requested commits. Marking is tracker-only; nothing is approved on GitHub.
- **"+N new"**: commits whose `firstSeenAt` is after a reviewer's last whole-PR review (`PR_APPROVED`/`PR_CHANGES_REQUESTED`/`PR_RE_REVIEWED`) and that they have no mark for. Informational only: no state change, no notification.
- **Links** (`src/utils/commit-links.ts`): generated single commit `https://github.com/{o}/{r}/pull/{n}/commits/{sha}`; range `.../pull/{n}/files/{parentOfOldest}..{newest}` with full SHAs (git `base..head` order, base exclusive; `commitsInRange` walks parent links from head to base). **Not yet verified against a real GitHub PR** — if GitHub's range picker turns out to treat the first SHA as inclusive, change `rangeLink`. Parsed: `/commit/{sha}`, `/pull/{n}/commits/{sha}`, `/pull/{n}/(files|changes)/{a}..{b}` (also `...`), `/compare/{a}...{b}`. When both ends of a pasted range are stored and the first is the newer one (Bitbucket-style order), the range is read reversed (`rangeEitherWay` in `commit.service.ts`).
- **Link → PR**: range and `/pull/{n}/commits/{sha}` links carry the PR number. A bare commit or compare link (by its head) is matched by the commit message's issue key (`[SHIP-467]`) against open PRs' source branches (`feature/SHIP-467`, digit-boundary aware), falling back to stored commit hashes; the message comes from the stored commit or the GitHub API. Several candidates → the user picks one.

### Webhook Events Handled

`POST /webhooks/github`, signed with `X-Hub-Signature-256` over the **raw body** (`express.json({ verify })` keeps it as `req.rawBody`; `GITHUB_WEBHOOK_SECRET` unset = unverified). Events for repositories outside `GITHUB_REPOS` are ignored (an org-level webhook sends every repo). `ping` → 200.

- `pull_request`: `opened` (create, sync commits, `PR_CREATED`, DM reviewers), `synchronize` (push: `PR_COMMITS_PUSHED` via head SHA change, DM reviewers who requested changes), `edited`/`reopened`/`ready_for_review`/`converted_to_draft` (update only), `review_requested` (a reviewer who already gave a verdict → GitHub's **re-request**: status `PENDING` + `PR_RE_REVIEW_REQUESTED` + DM; a reviewer added to a PR older than 60 s → "new PR" DM to them only, so the `opened` + `review_requested` burst at creation does not double-notify; a requested **team** → its members, see below), `review_request_removed` (drop that reviewer), `closed` (`merged` → `MERGED`/`PR_MERGED`, else `DECLINED`/`PR_DECLINED`).
- `pull_request_review`: `submitted` approved / changes_requested → verdict (drive-by reviewers are added as reviewers; the author and bots are ignored), commented → `PR_REVIEW_COMMENTED` for a reviewer of the PR (any body; resolves their requested commits; status → `CHANGES_REQUESTED` unless stored `APPROVED`), plus a comment when it has a body; `dismissed` → status `PENDING`, except for a reviewer stored as `APPROVED` (GitHub's stale-approval dismissal on push), which is ignored.
- `pull_request_review_comment` created, `issue_comment` created on a PR → `PR_COMMENT_ADDED` + comment debouncer. An `issue_comment` on a PR the tracker has never seen imports it through the API (`src/github/import.ts`).

**Reviewers on GitHub**: GitHub removes a reviewer from `requested_reviewers` once they submit a review, so `createOrUpdatePR` only **adds** requested reviewers; removal happens only on `review_request_removed`. `/pr admin init` (and the import path) rebuild reviewers and verdicts from `GET /pulls/{n}/reviews` (`toIncomingPullRequest(pr, reviews)`: latest APPROVED/CHANGES_REQUESTED/DISMISSED per user; someone currently re-requested is `PENDING`).

**Team reviewers** (`src/github/teams.ts`): a requested team is expanded into its members (`GET /orgs/{org}/teams/{slug}/members`, cached 10 min; needs the organization permission **Members: Read-only** on `GITHUB_TOKEN`), each becoming an ordinary `PRReviewer`; bots and whoever opened the PR are left out. A team request never resets an existing verdict. Members stay reviewers after one of them reviews, even though GitHub then considers the team request fulfilled. Removing the team drops its members except those requested by name, covered by another requested team, or who already reviewed. If the members cannot be read, a warning is logged and the team is skipped (nobody is removed). Both team events re-read the PR from GitHub first, because team auto-assignment swaps a team for a person within a second and webhooks may arrive out of order. Members are added on `opened`, on the team's own `review_requested` and on import; other events (a push, `ready_for_review`, a sibling `review_requested`) do not expand teams, because adding people silently there would cost them the DM. At startup `backfillTeamReviewers` adds missing members to stored open PRs without notifying anyone.

### Slack Commands

All commands use `/pr` prefix: `status <owner/repo/number>`, `my-reviews`, `my-prs`, `nudge <owner/repo/number>`, `review <github link> [pr-number]` (author), `reviewed <github link> [pr-number]`, `mute`, `unmute`, `watch`, `unwatch`, `help`, `admin` (requires the caller to be in `SLACK_ADMIN_USER_ID`, a comma-separated list; `isAdminSlackUser` in `src/utils/admin.ts`)

### Database Models

- **User**: Links `githubId`/`githubLogin` ↔ `slackUserId` (`bitbucketUuid` kept for history; `bitbucketEmail` is simply the user's email). Admin `link-github` sets `githubLogin` ahead of the first webhook; `merge` also moves commit marks, AI reviews and the GitHub ids. Has `isWatcher` flag for observers (management) who receive all PR notifications.
- **PullRequest**: Unique by (provider, bitbucketId, repositorySlug, workspaceSlug). `provider` is `BITBUCKET` for history from before the move and `GITHUB` for everything new; `bitbucketId` holds the GitHub PR number for GitHub rows (column names kept so `prisma db push` never drops data), `workspaceSlug` the owner, `repositorySlug` the repo name. `isDraft` mirrors GitHub's `draft` flag; drafts are left off every dashboard board and cannot be hurried. `sourceCommitHash` holds the branch head last seen; comparing it against an incoming payload is how a real push is told apart from a title/description edit.
- **PRReviewer**: Junction table with review status
- **PREvent**: Audit log of all PR events. `PR_COMMITS_PUSHED` is ours, not GitHub's — emitted only when `sourceCommitHash` actually changes, and it is what invalidates stale reviewer verdicts. `PR_HURRIED` / `PR_REVIEWERS_HURRIED` are also ours (dashboard "Hurry up").
- **PRCommit**: A PR's commits (unique per PR + hash), with `parentHash`, `position` (0 = oldest), rebase-stable `patchKey`, `firstSeenAt` and `removedAt`.
- **CommitReviewMark**: Per PR × reviewer × `patchKey`: `REQUESTED` (with requester and time) or `REVIEWED`. `PR_COMMIT_REVIEW_REQUESTED` / `PR_COMMITS_REVIEWED` events log the same in the activity feed.
- **AiReview**: At most one per PullRequest (unique `pullRequestId`); who requested it, status, Claude's final message and cost.

### Testing

Tests mock Prisma client via `tests/setup.ts`. Services are tested in isolation with mocked dependencies.

**Test structure:**
- `tests/*.test.ts` - Unit tests for individual services
- `tests/functional/*.test.ts` - End-to-end workflow tests
- `tests/fixtures/github-payloads.ts` - GitHub webhook payload builders, test users/repo and matching DB rows

**Vitest note:** `vi.mock()` calls are hoisted to top of file. Variables referenced in mock factories must be defined inside the factory function, not outside.

## Code Style

- Never add comments - code should be self-explanatory with clear, understandable variable and function names
