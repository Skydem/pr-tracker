# PR Tracker

Pull Request tracking application that monitors GitHub pull requests and sends Slack notifications to keep your team informed about code reviews.

## Features

- Tracks PR events (created, updated, approved, changes requested, comments, merged, declined)
- Sends Slack DM notifications to relevant team members
- Slash commands to check PR status and pending reviews
- Commit-level re-review: authors ask reviewers to look at the commits from any commit to the latest, copy a GitHub link to exactly those commits, and reviewers mark them reviewed from the dashboard, Slack, or by pasting the link
- Automatic user linking: a new GitHub account is attached to the existing tracker user with the same name or email (keeping their Slack link), and commit emails are matched against Slack
- Mute/unmute notifications per user
- Admin commands for user management

## Tech Stack

- **Runtime**: Node.js 22+ with TypeScript
- **Database**: PostgreSQL with Prisma ORM
- **Slack**: Bolt SDK with Socket Mode support
- **Testing**: Vitest

## Prerequisites

- Node.js 22+
- Docker and Docker Compose
- GitHub repositories you can add webhooks to (or an organization you own) and a fine-grained personal access token
- Slack workspace with permission to create apps

## Quick Start

### 1. Clone and Install

```bash
git clone <repository-url>
cd pr-tracker
npm install
```

### 2. Create Environment File

```bash
cp .env.example .env
```

### 3. Create Slack App

#### Option A: Using Manifest (Recommended)

1. Go to [api.slack.com/apps](https://api.slack.com/apps) and click **Create New App**
2. Choose **From an app manifest**
3. Select your workspace
4. Paste the contents of `slack-manifest.yaml` from this repository
5. Review and click **Create**
6. Go to **Basic Information** → **App-Level Tokens** → **Generate Token** with `connections:write` scope
7. Copy the token (`xapp-...`) to your `.env` as `SLACK_APP_TOKEN`

To switch from Socket Mode to HTTP mode (for production):
1. Go to **Socket Mode** and disable it
2. Go to **Slash Commands** → edit `/pr` → set Request URL to `https://your-domain.com/slack/events`

#### Option B: Manual Setup

1. Go to [api.slack.com/apps](https://api.slack.com/apps) and click **Create New App**
2. Choose **From scratch**, name it "PR Tracker", select your workspace

**Configure OAuth & Permissions:**

Navigate to **OAuth & Permissions** and add these Bot Token Scopes:
- `chat:write` - Send messages
- `commands` - Handle slash commands
- `users:read` - Look up users
- `users:read.email` - Match users by email

**Create Slash Command:**

Navigate to **Slash Commands** and create:
- Command: `/pr`
- Request URL: `https://your-domain.com/slack/events`
- Description: `PR Tracker commands`
- Usage Hint: `[status|my-reviews|my-prs|nudge|review|reviewed|mute|unmute|help]`

#### Enable Socket Mode (Optional, for local development)

Navigate to **Socket Mode**, enable it, and generate an App Token with `connections:write` scope.

#### Install App

Navigate to **Install App** and click **Install to Workspace**.

#### Get Credentials

Add to your `.env`:
```
SLACK_BOT_TOKEN=xoxb-...      # OAuth & Permissions → Bot User OAuth Token
SLACK_SIGNING_SECRET=...       # Basic Information → Signing Secret
SLACK_APP_TOKEN=xapp-...       # Basic Information → App-Level Tokens (if using Socket Mode)
```

### 4. Configure GitHub

#### Token

Create a **fine-grained personal access token** (GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens):
- Resource owner: the organization that owns the repositories (the org may have to approve the token)
- Repository access: only the tracked repositories
- Permissions: **Pull requests: Read and write** (write is only needed for the AI review comments), **Contents: Read-only**, **Metadata: Read-only**
- Organization permissions: **Members: Read-only** (needed to turn a requested team into its individual reviewers)

```
GITHUB_TOKEN=github_pat_...
GITHUB_REPOS=acme/backend,acme/frontend   # owner/repo, comma-separated
```

#### Webhook

Organization → Settings → Webhooks (covers every repository; events from repositories outside `GITHUB_REPOS` are ignored), or Repository → Settings → Webhooks for each repository:
- Payload URL: `https://your-domain.com/webhooks/github`
- Content type: **application/json**
- Secret: `openssl rand -hex 32`, also stored as `GITHUB_WEBHOOK_SECRET`
- Events: **Let me select individual events** → Pull requests, Pull request reviews, Pull request review comments, Issue comments

GitHub sends a `ping` right away; it should show a green 200 under Recent Deliveries. Afterwards run `/pr admin init` once to import the PRs that were already open.

### 5. Start the Application

#### Using Docker (Recommended)

```bash
docker-compose up -d
```

This starts PostgreSQL and the app. The app will be available at `http://localhost:3000`.

#### Manual Setup

```bash
# Start PostgreSQL separately
docker-compose up -d postgres

# Run database migrations
npm run db:migrate

# Start in development mode
npm run dev
```

## Usage

### Account Linking

The first time a GitHub account shows up, the tracker reads its profile name and attaches it to the existing tracker user with the same name or email (keeping their Slack link, mute and watcher settings); otherwise it creates a user and tries to match it to Slack by name, and later by the email on their commits. When that guesses wrong or not at all, an admin can fix it:

```
/pr admin link-github <github-login> @slack-user   # before or after their first PR
/pr admin merge "github-login" "Display Name"      # if a duplicate user was already created
/pr admin link "Display Name" @slack-user
```

### Available Commands

| Command | Description |
|---------|-------------|
| `/pr help` | Show all commands |
| `/pr my-reviews` | List PRs waiting for your review |
| `/pr my-prs` | List your open PRs with status |
| `/pr status owner/repo/123` | View specific PR details |
| `/pr nudge owner/repo/123` | Remind pending reviewers |
| `/pr review <github link> [pr-number]` | Authors: request a re-review from the link's first commit to the latest, picking reviewers in a private message |
| `/pr reviewed <github link> [pr-number]` | Mark the commit or commit range in a GitHub link (commit, PR commit, PR `files/A..B` range, or compare) as reviewed by you |
| `/pr mute` | Disable DM notifications |
| `/pr unmute` | Enable DM notifications |
| `/pr admin` | Admin commands (requires `SLACK_ADMIN_USER_ID`) |

### Notification Rules

| Event | Who Gets Notified |
|-------|-------------------|
| PR Created | All reviewers |
| Reviewer added later | That reviewer |
| Review re-requested on GitHub | That reviewer (counts as a re-review request) |
| Commits pushed | Reviewers who requested changes |
| Changes Requested | PR author |
| All Approved | PR author |
| Comment Added | PR author (if commenter ≠ author) |

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `SLACK_BOT_TOKEN` | Yes | Slack Bot OAuth token (`xoxb-...`) |
| `SLACK_SIGNING_SECRET` | Yes | Slack app signing secret |
| `SLACK_APP_TOKEN` | No | Slack app token for Socket Mode (`xapp-...`) |
| `SLACK_ADMIN_USER_ID` | No | Slack user ID for admin commands (`U...`) |
| `GITHUB_WEBHOOK_SECRET` | Recommended | Secret for validating GitHub webhooks (`X-Hub-Signature-256`); unset means unverified |
| `GITHUB_TOKEN` | Recommended | Fine-grained PAT; needed for commit tracking, team reviewers, user names, `/pr admin init` and the AI review |
| `GITHUB_REPOS` | Recommended | Tracked repositories as `owner/repo`, comma-separated; webhooks for other repositories are ignored |
| `PORT` | No | Server port (default: 3000) |
| `AI_REVIEW_REPO_PATH` | No | Absolute path to a checkout of the reviewed repo; enables the dashboard's "Request AI review" button |
| `AI_REVIEW_PLUGIN_PATH` | No | Claude Code plugin holding the review command (default: `ai-review/code-review-github` in this repo) |
| `AI_REVIEW_COMMAND` | No | Slash command to run (default: `/code-review-github:code-review`) |
| `AI_REVIEW_CLAUDE_BIN` | No | Claude Code binary (default: `claude`) |
| `AI_REVIEW_GITHUB_TOKEN` | No | Token the review's `gh` CLI uses; needs Pull requests: Read and write (default: `GITHUB_TOKEN`) |
| `AI_REVIEW_TIMEOUT_MINUTES` | No | Kill a review that runs longer than this (default: 30) |
| `APP_UID` / `APP_GID` | No | Host uid/gid the app container runs as, so it can use the mounted `~/.claude` credentials (default: 1000) |

## AI Code Review

When `AI_REVIEW_REPO_PATH` is set, a developer signed in with Slack sees **Request AI review** on their own open pull requests. The tracker runs the review command shipped in `ai-review/code-review-github` (`/code-review-github:code-review`, always on Opus at medium effort) headless from that checkout, so the command can load the repo's skills and CLAUDE.md files; the command reads the diff with the `gh` CLI and posts each finding as an inline review comment on the line it concerns, or a single general comment when nothing is found. It is a code-reading review: the only shell commands the headless session may run are `gh pr view/diff` and `gh api` on that one pull request, so it never runs tests, linters or builds.

Rules:
- Only the PR author can request it, and each PR gets one review. Only a failed run can be retried.
- Reviews run one at a time; the dashboard shows `queued` / `running` / `AI reviewed` / `failed` on the PR row and the author gets a Slack DM when it finishes.
- The Docker image ships the Claude Code CLI and mounts your `~/.claude` (OAuth login, settings, project memory); run `claude` once on the host to log in. GitHub access uses `AI_REVIEW_GITHUB_TOKEN`, falling back to `GITHUB_TOKEN`; the token must be allowed to write pull request comments. The image ships a pinned `gh` CLI.

## Health Check

Verify the app is running:

```bash
curl http://localhost:3000/health
```

## Troubleshooting

### Users not receiving notifications

1. Check `/pr admin users`: is the person's tracker user linked to both a GitHub login and Slack? Fix with `/pr admin link-github` or `/pr admin merge`
2. If emails differ, admin can link manually: `/pr admin link "Name" @user`
3. Verify the bot has permission to DM the user
4. Check if user has muted notifications: `/pr unmute`

### Webhooks not working

1. Check the webhook URL is publicly accessible
2. Verify the webhook secret matches (if configured)
3. Check server logs for incoming webhook events

### Database connection issues

1. Ensure PostgreSQL is running: `docker-compose ps`
2. Verify `DATABASE_URL` in `.env` is correct
3. Run migrations: `npm run db:migrate`

## Development

```bash
npm run dev          # Start with hot reload
npm test             # Run tests
npm run test:watch   # Run tests in watch mode
npm run build        # Compile TypeScript
```

### Database Commands

```bash
npm run db:generate  # Regenerate Prisma client
npm run db:migrate   # Create and apply migrations
npm run db:push      # Push schema changes (dev only)
```

## License

[ISC](LICENSE)
