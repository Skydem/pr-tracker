import type { Request, Response, Router } from "express";
import express from "express";
import * as z from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  markReviewed,
  myPullRequests,
  myReviews,
  pullRequestStatus,
  requestReReview,
  type ToolOutcome,
} from "./tools.js";

const PR_REF_SHAPE = {
  number: z.number().int().positive().describe("Pull request number on GitHub"),
  repo: z
    .string()
    .optional()
    .describe('Repository name, e.g. "shiplink" or "Shiplink-se/backend". Only needed when the number is open in several repos.'),
};

export function userIdFrom(authInfo: AuthInfo | undefined): string {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== "string" || userId === "") {
    throw new Error("Missing authenticated user");
  }
  return userId;
}

function asResult(outcome: ToolOutcome): CallToolResult {
  return {
    content: [{ type: "text", text: outcome.text }],
    ...(outcome.isError ? { isError: true } : {}),
  };
}

export function buildMcpServer(): McpServer {
  const server = new McpServer(
    { name: "pr-tracker", version: "1.0.0" },
    {
      instructions:
        "PR Tracker tracks GitHub pull request reviews for the Shiplink team. Every tool acts as the signed-in person. " +
        "Use my_reviews for 'what do I have to review', my_pull_requests for the person's own PRs, pull_request_status for one PR and its commits. " +
        "mark_reviewed and request_re_review change state and send Slack messages, so confirm with the user first.",
    }
  );

  server.registerTool(
    "my_reviews",
    {
      title: "My review queue",
      description:
        "Pull requests waiting for the signed-in person's review: first reviews and requested re-reviews (with the commits to look at and a diff link).",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (extra) => asResult(await myReviews(userIdFrom(extra.authInfo)))
  );

  server.registerTool(
    "my_pull_requests",
    {
      title: "My pull requests",
      description: "The signed-in person's own open pull requests, their review status and who they are waiting on.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (extra) => asResult(await myPullRequests(userIdFrom(extra.authInfo)))
  );

  server.registerTool(
    "pull_request_status",
    {
      title: "Pull request status",
      description:
        "Review status of one open pull request: each reviewer's state, who it waits on, and its commits (short hash, message) oldest first.",
      inputSchema: PR_REF_SHAPE,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => asResult(await pullRequestStatus(args))
  );

  server.registerTool(
    "mark_reviewed",
    {
      title: "Mark as reviewed",
      description:
        "Mark a requested re-review as done by the signed-in reviewer: all commits waiting for them on that PR, or only the commits in a GitHub commit / commit-range link. " +
        "The PR author gets a Slack message. It does not approve on GitHub.",
      inputSchema: {
        ...PR_REF_SHAPE,
        link: z
          .string()
          .optional()
          .describe("Optional GitHub commit or PR commit-range link; only those commits are marked."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args, extra) => asResult(await markReviewed(userIdFrom(extra.authInfo), args))
  );

  server.registerTool(
    "request_re_review",
    {
      title: "Request re-review",
      description:
        "As the PR author, ask reviewers to look again: the whole PR, or only from a given commit to the latest (e.g. the fixes just pushed — pass the oldest new commit). " +
        "Reviewers get a Slack message with the commits and a diff link. Defaults to all reviewers of the PR.",
      inputSchema: {
        ...PR_REF_SHAPE,
        from_commit: z
          .string()
          .optional()
          .describe("Hash (7+ characters) of the first commit to review; everything from it to the latest is requested. Omit for the whole PR."),
        reviewers: z
          .array(z.string())
          .optional()
          .describe("Reviewer names or GitHub logins; must be reviewers of this PR. Omit to ask all of them."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args, extra) =>
      asResult(
        await requestReReview(userIdFrom(extra.authInfo), {
          number: args.number,
          repo: args.repo,
          fromCommit: args.from_commit,
          reviewers: args.reviewers,
        })
      )
  );

  return server;
}

export function createMcpRouter(): Router {
  const router = express.Router();

  router.post("/", async (req: Request, res: Response) => {
    const server = buildMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("[MCP] Request failed:", error);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  const notAllowed = (_req: Request, res: Response) => {
    res
      .status(405)
      .set("Allow", "POST")
      .json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  };
  router.get("/", notAllowed);
  router.delete("/", notAllowed);

  return router;
}
