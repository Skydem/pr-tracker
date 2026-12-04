import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { prisma } from "../src/db/client.js";
import { mountMcp } from "../src/mcp/index.js";
import { McpOAuthProvider, hashSecret, normalizeResource } from "../src/mcp/oauth-provider.js";
import type { Viewer } from "../src/auth/viewer.js";

vi.mock("../src/mcp/tools.js", () => ({
  myReviews: vi.fn(async (userId: string) => ({ text: `reviews for ${userId}` })),
  myPullRequests: vi.fn(),
  pullRequestStatus: vi.fn(async (ref: { number: number; repo?: string }) => ({ text: `status of #${ref.number}` })),
  markReviewed: vi.fn(),
  requestReReview: vi.fn(),
}));

const SECRET = "test-mcp-secret";

type Row = Record<string, any>;

// Minimal in-memory stand-in for the three OAuth tables, enough for the provider's queries.
function installOAuthStore() {
  const clients = new Map<string, Row>();
  const codes = new Map<string, Row>();
  const tokens: Row[] = [];

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (key === "OR") return (condition as Row[]).some((alternative) => matches(row, alternative));
      if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
        if ("gt" in condition) return row[key] > condition.gt;
      }
      return row[key] === condition;
    });

  vi.mocked(prisma.oAuthClient.create).mockImplementation((async ({ data }: any) => {
    clients.set(data.clientId, { ...data });
    return data;
  }) as any);
  vi.mocked(prisma.oAuthClient.findUnique).mockImplementation((async ({ where }: any) => clients.get(where.clientId) ?? null) as any);

  vi.mocked(prisma.oAuthCode.create).mockImplementation((async ({ data }: any) => {
    codes.set(data.codeHash, { usedAt: null, ...data });
    return data;
  }) as any);
  vi.mocked(prisma.oAuthCode.findUnique).mockImplementation((async ({ where }: any) => codes.get(where.codeHash) ?? null) as any);
  vi.mocked(prisma.oAuthCode.updateMany).mockImplementation((async ({ where, data }: any) => {
    const hits = [...codes.values()].filter((row) => matches(row, where));
    hits.forEach((row) => Object.assign(row, data));
    return { count: hits.length };
  }) as any);

  vi.mocked(prisma.oAuthToken.create).mockImplementation((async ({ data }: any) => {
    const row = { id: `tok-${tokens.length + 1}`, rotatedAt: null, revokedAt: null, lastUsedAt: null, ...data };
    tokens.push(row);
    return row;
  }) as any);
  vi.mocked(prisma.oAuthToken.findUnique).mockImplementation((async ({ where }: any) => {
    const [key, value] = Object.entries(where)[0]!;
    return tokens.find((row) => row[key] === value) ?? null;
  }) as any);
  vi.mocked(prisma.oAuthToken.update).mockImplementation((async ({ where, data }: any) => {
    const row = tokens.find((candidate) => candidate.id === where.id)!;
    Object.assign(row, data);
    return row;
  }) as any);
  vi.mocked(prisma.oAuthToken.updateMany).mockImplementation((async ({ where, data }: any) => {
    const hits = tokens.filter((row) => matches(row, where));
    hits.forEach((row) => Object.assign(row, data));
    return { count: hits.length };
  }) as any);

  return { clients, codes, tokens };
}

function pkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

const LINKED: Viewer = { userId: "user-1", slackUserId: "U1", displayName: "Tomasz" };
const REDIRECT = "http://127.0.0.1:33418/callback";

describe("MCP OAuth flow (HTTP)", () => {
  let server: Server;
  let base: string;
  let viewer: Viewer | null;
  let store: ReturnType<typeof installOAuthStore>;

  beforeEach(async () => {
    store = installOAuthStore();
    viewer = LINKED;
    vi.spyOn(console, "log").mockImplementation(() => {});

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.viewer = viewer;
      next();
    });

    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    mountMcp(app, { publicUrl: base, secret: SECRET });
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  async function register(): Promise<string> {
    const response = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude Code",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { client_id: string }).client_id;
  }

  async function startAuthorize(clientId: string, challenge: string): Promise<string> {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "xyz",
      resource: `${base}/mcp`,
    });
    const response = await fetch(`${base}/authorize?${params}`, { redirect: "manual" });
    expect(response.status).toBe(302);
    const location = response.headers.get("location")!;
    expect(location.startsWith("/mcp-auth/consent?req=")).toBe(true);
    return new URL(location, base).searchParams.get("req")!;
  }

  async function approve(requestToken: string): Promise<URL> {
    const response = await fetch(`${base}/mcp-auth/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ req: requestToken, decision: "allow" }),
      redirect: "manual",
    });
    expect(response.status).toBe(302);
    return new URL(response.headers.get("location")!);
  }

  async function exchange(body: Record<string, string>) {
    return fetch(`${base}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
  }

  async function rpc(accessToken: string, method: string, params: Record<string, unknown>) {
    return fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }

  async function callTool(accessToken: string, name: string, args: Record<string, unknown> = {}) {
    return rpc(accessToken, "tools/call", { name, arguments: args });
  }

  async function connect(): Promise<string> {
    const clientId = await register();
    const { verifier, challenge } = pkcePair();
    const code = (await approve(await startAuthorize(clientId, challenge))).searchParams.get("code")!;
    const response = await exchange({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier });
    return ((await response.json()) as { access_token: string }).access_token;
  }

  it("advertises protected resource and authorization server metadata", async () => {
    const resource = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [`${base}/`] });

    const server = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(server).toMatchObject({
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      code_challenge_methods_supported: ["S256"],
    });
    expect(server.token_endpoint_auth_methods_supported).not.toContain("client_secret_basic");
  });

  it("answers an unauthenticated MCP call with 401 and the resource metadata URL", async () => {
    const response = await fetch(`${base}/mcp`, { method: "POST", body: "{}" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`
    );
  });

  it("runs register → authorize → consent → token → tool call as the signed-in user", async () => {
    const clientId = await register();
    const { verifier, challenge } = pkcePair();
    const requestToken = await startAuthorize(clientId, challenge);

    const consent = await fetch(`${base}/mcp-auth/consent?req=${encodeURIComponent(requestToken)}`);
    expect(consent.status).toBe(200);
    expect(consent.headers.get("x-frame-options")).toBe("DENY");
    const html = await consent.text();
    expect(html).toContain("127.0.0.1:33418");
    expect(html).toContain("Tomasz");

    const callback = await approve(requestToken);
    expect(callback.origin + callback.pathname).toBe(REDIRECT);
    expect(callback.searchParams.get("state")).toBe("xyz");
    const code = callback.searchParams.get("code")!;

    const tokenResponse = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      resource: `${base}/mcp`,
    });
    expect(tokenResponse.status).toBe(200);
    const tokens = (await tokenResponse.json()) as { access_token: string; refresh_token: string; token_type: string };
    expect(tokens.token_type).toBe("Bearer");
    expect(store.tokens[0]!.accessHash).toBe(hashSecret(tokens.access_token));
    expect(JSON.stringify(store.tokens)).not.toContain(tokens.access_token);

    const toolResponse = await callTool(tokens.access_token, "my_reviews");
    expect(toolResponse.status).toBe(200);
    const result = (await toolResponse.json()) as { result: { content: { text: string }[] } };
    expect(result.result.content[0]!.text).toBe("reviews for user-1");

    const replay = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
    });
    expect(replay.status).toBe(400);
  });

  it("initializes, lists the five tools with their input schemas and passes tool arguments", async () => {
    const accessToken = await connect();

    const init = await rpc(accessToken, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.status).toBe(200);
    const initBody = (await init.json()) as { result: { serverInfo: { name: string }; instructions: string } };
    expect(initBody.result.serverInfo.name).toBe("pr-tracker");

    const list = (await (await rpc(accessToken, "tools/list", {})).json()) as {
      result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] }; annotations?: Record<string, unknown> }[] };
    };
    const tools = new Map(list.result.tools.map((tool) => [tool.name, tool]));
    expect([...tools.keys()].sort()).toEqual(
      ["mark_reviewed", "my_pull_requests", "my_reviews", "pull_request_status", "request_re_review"]
    );
    expect(tools.get("pull_request_status")!.inputSchema.required).toEqual(["number"]);
    expect(Object.keys(tools.get("request_re_review")!.inputSchema.properties!)).toEqual(
      expect.arrayContaining(["number", "repo", "from_commit", "reviewers"])
    );
    expect(tools.get("mark_reviewed")!.annotations).toMatchObject({ readOnlyHint: false });

    const call = (await (await callTool(accessToken, "pull_request_status", { number: 21 })).json()) as {
      result: { content: { text: string }[] };
    };
    expect(call.result.content[0]!.text).toBe("status of #21");

    const invalid = (await (await callTool(accessToken, "pull_request_status", { number: "abc" })).json()) as {
      result?: { isError?: boolean };
      error?: unknown;
    };
    expect(invalid.error ?? invalid.result?.isError).toBeTruthy();
  });

  it("supports confidential clients that authenticate with client_secret_post", async () => {
    const registration = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "claude.ai", redirect_uris: [REDIRECT] }),
    });
    const { client_id, client_secret, client_secret_expires_at } = (await registration.json()) as {
      client_id: string;
      client_secret: string;
      client_secret_expires_at: number;
    };
    expect(client_secret).toBeTruthy();
    expect(client_secret_expires_at).toBe(0);

    const { verifier, challenge } = pkcePair();
    const code = (await approve(await startAuthorize(client_id, challenge))).searchParams.get("code")!;

    const withoutSecret = await exchange({ grant_type: "authorization_code", client_id, code, code_verifier: verifier });
    expect(withoutSecret.status).toBe(400);

    const code2 = (await approve(await startAuthorize(client_id, challenge))).searchParams.get("code")!;
    const withSecret = await exchange({ grant_type: "authorization_code", client_id, client_secret, code: code2, code_verifier: verifier });
    expect(withSecret.status).toBe(200);
  });

  it("rejects a wrong PKCE verifier", async () => {
    const clientId = await register();
    const { challenge } = pkcePair();
    const code = (await approve(await startAuthorize(clientId, challenge))).searchParams.get("code")!;

    const response = await exchange({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: pkcePair().verifier,
    });
    expect(response.status).toBe(400);
  });

  it("sends a signed-out visitor to Slack sign-in and back to the consent page", async () => {
    viewer = null;
    const clientId = await register();
    const requestToken = await startAuthorize(clientId, pkcePair().challenge);

    const response = await fetch(`${base}/mcp-auth/consent?req=${encodeURIComponent(requestToken)}`, { redirect: "manual" });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!, base);
    expect(location.pathname).toBe("/auth/slack");
    expect(location.searchParams.get("returnTo")).toBe(`/mcp-auth/consent?req=${encodeURIComponent(requestToken)}`);
  });

  it("refuses a Slack account that is not linked to a developer", async () => {
    viewer = { userId: null, slackUserId: "U9", displayName: "Guest" };
    const clientId = await register();
    const requestToken = await startAuthorize(clientId, pkcePair().challenge);

    const response = await fetch(`${base}/mcp-auth/consent?req=${encodeURIComponent(requestToken)}`);
    expect(response.status).toBe(403);
    expect(store.codes.size).toBe(0);
  });

  it("returns access_denied with the state when the user cancels", async () => {
    const clientId = await register();
    const requestToken = await startAuthorize(clientId, pkcePair().challenge);

    const response = await fetch(`${base}/mcp-auth/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ req: requestToken, decision: "deny" }),
      redirect: "manual",
    });
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe("xyz");
    expect(store.codes.size).toBe(0);
  });

  it("rejects a forged consent request", async () => {
    const response = await fetch(`${base}/mcp-auth/consent?req=not-a-token`);
    expect(response.status).toBe(400);
  });
});

describe("McpOAuthProvider tokens", () => {
  const client = { client_id: "client-1", redirect_uris: [REDIRECT] } as any;
  let now: Date;
  let provider: McpOAuthProvider;
  let store: ReturnType<typeof installOAuthStore>;

  beforeEach(() => {
    store = installOAuthStore();
    now = new Date("2026-12-04T10:00:00Z");
    provider = new McpOAuthProvider({ resourceUrl: "https://pr.example/mcp", secret: SECRET, now: () => now });
  });

  async function grant(resource: string | null = "https://pr.example/mcp") {
    const code = await provider.issueAuthorizationCode(
      { typ: "mcp-authorization", clientId: "client-1", redirectUri: REDIRECT, codeChallenge: "c", state: null, resource, exp: 0 },
      "user-1"
    );
    return provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT);
  }

  it("expires authorization codes after 10 minutes", async () => {
    const code = await provider.issueAuthorizationCode(
      { typ: "mcp-authorization", clientId: "client-1", redirectUri: REDIRECT, codeChallenge: "c", state: null, resource: null, exp: 0 },
      "user-1"
    );
    now = new Date(now.getTime() + 11 * 60 * 1000);
    await expect(provider.exchangeAuthorizationCode(client, code)).rejects.toThrow(/expired|invalid/i);
  });

  it("rejects a code redeemed with another redirect_uri or by another client", async () => {
    const issue = () =>
      provider.issueAuthorizationCode(
        { typ: "mcp-authorization", clientId: "client-1", redirectUri: REDIRECT, codeChallenge: "c", state: null, resource: null, exp: 0 },
        "user-1"
      );
    await expect(provider.exchangeAuthorizationCode(client, await issue(), undefined, "http://evil/cb")).rejects.toThrow(/redirect_uri/);
    await expect(provider.exchangeAuthorizationCode({ ...client, client_id: "other" }, await issue())).rejects.toThrow(/another client/);
  });

  it("verifies a fresh access token and carries the user id", async () => {
    const tokens = await grant();
    const info = await provider.verifyAccessToken(tokens.access_token);
    expect(info.extra).toEqual({ userId: "user-1" });
    expect(info.expiresAt).toBe(Math.floor(now.getTime() / 1000) + 3600);
  });

  it("accepts tokens granted without a resource parameter", async () => {
    const tokens = await grant(null);
    await expect(provider.verifyAccessToken(tokens.access_token)).resolves.toMatchObject({ clientId: "client-1" });
  });

  it("rejects expired, revoked and foreign-resource access tokens", async () => {
    const expired = await grant();
    now = new Date(now.getTime() + 61 * 60 * 1000);
    await expect(provider.verifyAccessToken(expired.access_token)).rejects.toThrow(/expired/);

    const revoked = await grant();
    await provider.revokeToken(client, { token: revoked.refresh_token });
    await expect(provider.verifyAccessToken(revoked.access_token)).rejects.toThrow();

    const foreign = await grant("https://other.example/mcp");
    await expect(provider.verifyAccessToken(foreign.access_token)).rejects.toThrow(/resource/);
  });

  it("rotates refresh tokens with a short grace window for parallel refreshes", async () => {
    const first = await grant();
    const second = await provider.exchangeRefreshToken(client, first.refresh_token);
    expect(second.refresh_token).not.toBe(first.refresh_token);

    now = new Date(now.getTime() + 30 * 1000);
    await expect(provider.exchangeRefreshToken(client, first.refresh_token)).resolves.toBeDefined();

    now = new Date(now.getTime() + 60 * 1000);
    await expect(provider.exchangeRefreshToken(client, first.refresh_token)).rejects.toThrow();
    await expect(provider.exchangeRefreshToken(client, second.refresh_token)).resolves.toBeDefined();
    expect(store.tokens.length).toBe(4);
  });

  it("normalizes resources by dropping fragments and trailing slashes", () => {
    expect(normalizeResource("https://pr.example/mcp/")).toBe("https://pr.example/mcp");
    expect(normalizeResource(new URL("https://pr.example/mcp#x"))).toBe("https://pr.example/mcp");
    expect(normalizeResource(undefined)).toBeNull();
  });
});
