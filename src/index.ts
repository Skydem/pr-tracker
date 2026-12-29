import pkg from "@slack/bolt";
const { App } = pkg;
import express from "express";
import { config } from "./config/env.js";
import { createGitHubWebhookRouter, type RequestWithRawBody } from "./webhooks/github.handler.js";
import { createDashboardRouter } from "./dashboard/dashboard.router.js";
import { createActivityApiRouter } from "./api/activity.router.js";
import { createAuthRouter } from "./auth/auth.router.js";
import { attachViewer, requireAccess } from "./auth/session.js";
import { registerGrantAccessAction } from "./auth/access-alerts.js";
import { mountMcp } from "./mcp/index.js";
import { backfillTeamReviewers } from "./github/teams.js";
import { registerAllCommands } from "./commands/index.js";
import { userService } from "./services/user.service.js";
import { slackService } from "./services/slack.service.js";
import { aiReviewService } from "./services/ai-review.service.js";
import { commitService } from "./services/commit.service.js";
import { prisma } from "./db/client.js";

async function main() {
  // Slack app with Socket Mode for slash commands
  const app = new App({
    token: config.slack.botToken,
    signingSecret: config.slack.signingSecret,
    socketMode: true,
    appToken: config.slack.appToken,
  });

  userService.setSlackApp(app);
  slackService.setApp(app);

  registerAllCommands(app);
  registerGrantAccessAction(app);

  app.action(/^(view_pr|review_pr|view_my_pr)/, async ({ ack }) => {
    await ack();
  });

  // Separate Express server for HTTP endpoints (webhooks, health)
  const httpServer = express();
  httpServer.set("trust proxy", true);
  httpServer.use(
    express.json({
      limit: "25mb",
      verify: (req, _res, buffer) => {
        (req as RequestWithRawBody).rawBody = buffer;
      },
    })
  );
  httpServer.use("/webhooks/github", createGitHubWebhookRouter());
  httpServer.use(attachViewer);
  try {
    mountMcp(httpServer);
  } catch (error) {
    console.error("MCP server: failed to start, continuing without it:", error);
  }
  httpServer.use("/auth", createAuthRouter());
  httpServer.use("/dashboard", requireAccess, createDashboardRouter());
  httpServer.use("/api", requireAccess, createActivityApiRouter());
  httpServer.get("/", (_req, res) => {
    res.redirect("/dashboard");
  });
  httpServer.get("/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  await prisma.$connect();
  console.log("Database connected");

  const interruptedReviews = await aiReviewService.recoverInterrupted();
  if (interruptedReviews > 0) {
    console.log(`AI review: marked ${interruptedReviews} interrupted review(s) as failed`);
  }
  console.log(
    aiReviewService.isEnabled()
      ? `AI review: enabled (repo ${config.aiReview.repoPath})`
      : "AI review: disabled (set AI_REVIEW_REPO_PATH to enable)"
  );

  if (!config.github.webhookSecret) {
    console.warn("GITHUB_WEBHOOK_SECRET is not set: GitHub webhook signatures are NOT verified");
  }
  if (!config.github.token) {
    console.warn("GITHUB_TOKEN is not set: commit tracking, user names and /pr admin init are disabled");
  }

  void commitService
    .backfillOpenPullRequests()
    .then(({ synced, failed }) => {
      if (synced > 0 || failed > 0) {
        console.log(`Commit tracking: backfilled ${synced} open PR(s), ${failed} failed`);
      }
    })
    .catch((error) => console.error("Commit tracking: backfill failed:", error));

  void backfillTeamReviewers()
    .then((added) => {
      if (added > 0) console.log(`Team reviewers: added ${added} reviewer(s) to open PRs`);
    })
    .catch((error) => console.error("Team reviewers: backfill failed:", error));

  // Start both servers
  await app.start();
  console.log("Slack app started (Socket Mode)");

  httpServer.listen(config.port, () => {
    console.log(`HTTP server running on port ${config.port}`);
    console.log(`Webhook endpoint: http://localhost:${config.port}/webhooks/github`);
    console.log(`Health check: http://localhost:${config.port}/health`);
    console.log(`Dashboard: http://localhost:${config.port}/dashboard`);
  });
}

main().catch((error) => {
  console.error("Failed to start application:", error);
  process.exit(1);
});

process.on("SIGTERM", async () => {
  console.log("Received SIGTERM, shutting down...");
  await prisma.$disconnect();
  process.exit(0);
});

process.on("SIGINT", async () => {
  console.log("Received SIGINT, shutting down...");
  await prisma.$disconnect();
  process.exit(0);
});
