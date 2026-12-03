import "dotenv/config";
import { resolve } from "node:path";

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function optionalEnv(key: string, defaultValue: string): string {
  return process.env[key] ?? defaultValue;
}

function optionalIntEnv(key: string, defaultValue: number): number {
  const parsed = parseInt(process.env[key] ?? "", 10);
  return Number.isFinite(parsed) ? parsed : defaultValue;
}

export const config = {
  port: optionalIntEnv("PORT", 3000),

  database: {
    url: requireEnv("DATABASE_URL"),
  },

  slack: {
    botToken: requireEnv("SLACK_BOT_TOKEN"),
    signingSecret: requireEnv("SLACK_SIGNING_SECRET"),
    appToken: requireEnv("SLACK_APP_TOKEN"),
    adminUserIds: optionalEnv("SLACK_ADMIN_USER_ID", "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
    clientId: optionalEnv("SLACK_CLIENT_ID", ""),
    clientSecret: optionalEnv("SLACK_CLIENT_SECRET", ""),
    teamId: optionalEnv("SLACK_TEAM_ID", ""),
  },

  auth: {
    sessionSecret: optionalEnv("SESSION_SECRET", ""),
    sessionDays: optionalIntEnv("SESSION_DAYS", 30),
    publicUrl: optionalEnv("PUBLIC_URL", "").replace(/\/+$/, ""),
  },

  dashboard: {
    staleDays: optionalIntEnv("DASHBOARD_STALE_DAYS", 3),
    hurryAfterHours: optionalIntEnv("DASHBOARD_HURRY_AFTER_HOURS", 24),
    hurryCooldownMinutes: optionalIntEnv("DASHBOARD_HURRY_COOLDOWN_MINUTES", 60),
  },

  aiReview: {
    repoPath: optionalEnv("AI_REVIEW_REPO_PATH", "").replace(/\/+$/, ""),
    repositorySlug: optionalEnv("AI_REVIEW_REPOSITORY_SLUG", ""),
    pluginPath: resolve(optionalEnv("AI_REVIEW_PLUGIN_PATH", "ai-review/code-review-github")),
    command: optionalEnv("AI_REVIEW_COMMAND", "/code-review-github:code-review"),
    claudeBin: optionalEnv("AI_REVIEW_CLAUDE_BIN", "claude"),
    timeoutMinutes: optionalIntEnv("AI_REVIEW_TIMEOUT_MINUTES", 30),
    githubToken: optionalEnv("AI_REVIEW_GITHUB_TOKEN", "") || optionalEnv("GITHUB_TOKEN", ""),
  },

  github: {
    apiUrl: optionalEnv("GITHUB_API_URL", "https://api.github.com").replace(/\/+$/, ""),
    token: optionalEnv("GITHUB_TOKEN", ""),
    webhookSecret: optionalEnv("GITHUB_WEBHOOK_SECRET", ""),
    repos: optionalEnv("GITHUB_REPOS", "")
      .split(",")
      .map((r) => r.trim())
      .filter((r) => /^[^/\s]+\/[^/\s]+$/.test(r)),
  },
};
