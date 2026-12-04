import type { Express, Request } from "express";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { config } from "../config/env.js";
import { isAuthConfigured } from "../auth/session.js";
import { createConsentRouter } from "./consent.router.js";
import { MCP_SCOPE, McpOAuthProvider } from "./oauth-provider.js";
import { createMcpRouter } from "./server.js";

export const MCP_PATH = "/mcp";

// Traefik sits behind a Cloudflare tunnel, so the client's address is in CF-Connecting-IP.
const rateLimit = {
  keyGenerator: (req: Request) => req.get("cf-connecting-ip") ?? req.ip ?? "unknown",
  validate: false,
} as const;

export function isMcpConfigured(): boolean {
  return isAuthConfigured() && config.auth.publicUrl !== "";
}

// Mounts the OAuth endpoints and metadata at the root, the bearer-protected MCP endpoint
// at /mcp, and the consent page at /mcp-auth. The consent router needs attachViewer
// to have run, so call this after it is installed.
export interface McpMountOptions {
  publicUrl: string;
  secret: string;
}

export function mountMcp(app: Express, options?: McpMountOptions): McpOAuthProvider | null {
  if (!options && !isMcpConfigured()) {
    console.warn("MCP server: disabled (needs PUBLIC_URL, SESSION_SECRET and the Slack sign-in client)");
    return null;
  }

  const { publicUrl, secret } = options ?? { publicUrl: config.auth.publicUrl, secret: config.auth.sessionSecret };
  const resourceServerUrl = new URL(`${publicUrl}${MCP_PATH}`);
  const provider = new McpOAuthProvider({ resourceUrl: resourceServerUrl.href, secret });

  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: new URL(publicUrl),
      resourceServerUrl,
      resourceName: "PR Tracker",
      scopesSupported: [MCP_SCOPE],
      authorizationOptions: { rateLimit },
      tokenOptions: { rateLimit },
      revocationOptions: { rateLimit },
      clientRegistrationOptions: { rateLimit, clientSecretExpirySeconds: 0 },
    })
  );

  app.use("/mcp-auth", createConsentRouter(provider));

  app.use(
    MCP_PATH,
    requireBearerAuth({
      verifier: provider,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceServerUrl),
    }),
    createMcpRouter()
  );

  console.log(`MCP server: enabled at ${resourceServerUrl.href}`);
  return provider;
}
