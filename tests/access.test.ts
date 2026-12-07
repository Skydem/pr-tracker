import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { prisma } from "../src/db/client.js";
import { config } from "../src/config/env.js";
import { encodeSignedToken } from "../src/auth/signed-token.js";
import { requireAccess } from "../src/auth/session.js";
import {
  GRANT_ACCESS_ACTION,
  notifyAdminsOfSignInProblem,
  registerGrantAccessAction,
  resetSignInAlertsForTests,
} from "../src/auth/access-alerts.js";
import { slackService } from "../src/services/slack.service.js";
import { userService } from "../src/services/user.service.js";
import { exchangeCodeForIdentity } from "../src/auth/slack-oidc.js";

vi.mock("../src/auth/slack-oidc.js", () => ({
  buildAuthorizeUrl: vi.fn(() => "https://slack.example/authorize"),
  exchangeCodeForIdentity: vi.fn(),
}));

const SECRET = "test-session-secret";
const ORIGIN = { ip: "203.0.113.7", userAgent: "Mozilla/5.0 test" };

function configureAuth(admins: string[] = ["UADMIN1", "UADMIN2"]) {
  vi.spyOn(config.auth, "sessionSecret", "get").mockReturnValue(SECRET);
  vi.spyOn(config.auth, "publicUrl", "get").mockReturnValue("");
  vi.spyOn(config.slack, "clientId", "get").mockReturnValue("client");
  vi.spyOn(config.slack, "clientSecret", "get").mockReturnValue("secret");
  vi.spyOn(config.slack, "teamId", "get").mockReturnValue("TOURS");
  vi.spyOn(config.slack, "adminUserIds", "get").mockReturnValue(admins);
}

async function listen(app: express.Express): Promise<{ server: Server; base: string }> {
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe("requireAccess (auth wall)", () => {
  let server: Server;
  let base: string;
  let viewer: unknown;

  beforeEach(async () => {
    configureAuth();
    viewer = null;
    const app = express();
    app.use((req, _res, next) => {
      req.viewer = viewer as any;
      next();
    });
    app.use("/dashboard", requireAccess, (_req, res) => {
      res.send("board");
    });
    app.use("/api", requireAccess, (_req, res) => {
      res.json({ ok: true });
    });
    ({ server, base } = await listen(app));
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("shows a signed-out browser a sign-in page whose Slack button returns to the same page", async () => {
    const response = await fetch(`${base}/dashboard?person=user-1`, {
      headers: { Accept: "text/html" },
      redirect: "manual",
    });

    expect(response.status).toBe(401);
    const html = await response.text();
    expect(html).toContain("Sign in to continue");
    expect(html).toContain(`href="/auth/slack?returnTo=${encodeURIComponent("/dashboard?person=user-1")}"`);
  });

  it("answers signed-out API calls with 401", async () => {
    const response = await fetch(`${base}/api/activity`, { headers: { Accept: "application/json" } });
    expect(response.status).toBe(401);
  });

  it("refuses a Slack account the tracker does not know", async () => {
    viewer = { userId: null, slackUserId: "UCEO", displayName: "The CEO" };

    const response = await fetch(`${base}/dashboard`, { headers: { Accept: "text/html" } });

    expect(response.status).toBe(403);
    const html = await response.text();
    expect(html).toContain("The CEO");
    expect(html).toContain("admins have been told");
    expect(html).toContain("Sign out");
  });

  it("lets a known person through", async () => {
    viewer = { userId: "user-1", slackUserId: "U1", displayName: "Tomasz" };

    const response = await fetch(`${base}/dashboard`, { headers: { Accept: "text/html" } });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("board");
  });

  it("fails closed when sign-in is not configured", async () => {
    vi.spyOn(config.slack, "clientId", "get").mockReturnValue("");

    const response = await fetch(`${base}/dashboard`);

    expect(response.status).toBe(503);
  });
});

describe("admin alerts about failed sign-ins", () => {
  beforeEach(() => {
    configureAuth();
    resetSignInAlertsForTests();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("DMs every admin, with a Grant access button for an unknown person", async () => {
    const sendDM = vi.spyOn(slackService, "sendDM").mockResolvedValue();

    await notifyAdminsOfSignInProblem(
      { kind: "UNLINKED", slackUserId: "UCEO", displayName: "The CEO", email: "ceo@example.com" },
      ORIGIN
    );

    expect(sendDM).toHaveBeenCalledTimes(2);
    expect(sendDM.mock.calls.map((call) => call[0])).toEqual(["UADMIN1", "UADMIN2"]);
    const [, blocks, text] = sendDM.mock.calls[0]!;
    expect(text).toContain("without access");
    const serialized = JSON.stringify(blocks);
    expect(serialized).toContain("<@UCEO>");
    expect(serialized).toContain("ceo@example.com");
    expect(serialized).toContain("203.0.113.7");
    expect(serialized).toContain(GRANT_ACCESS_ACTION);
  });

  it("does not offer a button for other failures", async () => {
    const sendDM = vi.spyOn(slackService, "sendDM").mockResolvedValue();

    await notifyAdminsOfSignInProblem(
      { kind: "WRONG_WORKSPACE", slackUserId: "UX", displayName: "Stranger", email: null, teamId: "TOTHER" },
      ORIGIN
    );

    const serialized = JSON.stringify(sendDM.mock.calls[0]![1]);
    expect(serialized).toContain("TOTHER");
    expect(serialized).not.toContain(GRANT_ACCESS_ACTION);
  });

  it("sends the same alert at most once per 15 minutes", async () => {
    const sendDM = vi.spyOn(slackService, "sendDM").mockResolvedValue();
    const problem = { kind: "EXPIRED" } as const;
    const start = new Date("2026-12-07T10:00:00Z");

    await notifyAdminsOfSignInProblem(problem, ORIGIN, start);
    await notifyAdminsOfSignInProblem(problem, ORIGIN, new Date(start.getTime() + 5 * 60 * 1000));
    await notifyAdminsOfSignInProblem(problem, { ...ORIGIN, ip: "198.51.100.1" }, new Date(start.getTime() + 6 * 60 * 1000));
    await notifyAdminsOfSignInProblem(problem, ORIGIN, new Date(start.getTime() + 16 * 60 * 1000));

    expect(sendDM).toHaveBeenCalledTimes(3 * 2);
  });
});

describe("Grant access button", () => {
  type Handler = (args: any) => Promise<void>;
  let handler: Handler;

  beforeEach(() => {
    configureAuth();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const app = { action: vi.fn((_id: string, fn: Handler) => (handler = fn)) };
    registerGrantAccessAction(app as any);
  });

  function click(userId: string) {
    const respond = vi.fn();
    const value = JSON.stringify({ slackUserId: "UCEO", displayName: "The CEO", email: "ceo@example.com" });
    return { respond, run: handler({ ack: vi.fn(), body: { user: { id: userId } }, action: { value }, respond }) };
  }

  it("creates access for the person and tells them", async () => {
    const grant = vi
      .spyOn(userService, "grantAccess")
      .mockResolvedValue({ user: { id: "user-9", displayName: "The CEO" } as any, created: true });
    const sendDM = vi.spyOn(slackService, "sendDM").mockResolvedValue();

    const { respond, run } = click("UADMIN1");
    await run;

    expect(grant).toHaveBeenCalledWith("UCEO", "The CEO", "ceo@example.com");
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ replace_original: true }));
    expect(sendDM).toHaveBeenCalledWith("UCEO", expect.anything(), "You now have access to PR Tracker");
  });

  it("ignores clicks from non-admins", async () => {
    const grant = vi.spyOn(userService, "grantAccess");

    const { respond, run } = click("URANDOM");
    await run;

    expect(grant).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ text: "Only an admin can grant access." }));
  });
});

describe("UserService.grantAccess", () => {
  it("reuses a user already linked to that Slack account", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "user-1", displayName: "Tomasz" } as any);

    const result = await userService.grantAccess("U1", "Tomasz", null);

    expect(result).toEqual({ user: { id: "user-1", displayName: "Tomasz" }, created: false });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("links an unlinked user with exactly the same name instead of creating a duplicate", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.user.findMany).mockResolvedValue([{ id: "user-5", displayName: "Andreas Larsson" }] as any);
    vi.mocked(prisma.user.update).mockResolvedValue({ id: "user-5" } as any);

    const result = await userService.grantAccess("UAND", "andreas larsson", null);

    expect(result.created).toBe(false);
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: "user-5" }, data: { slackUserId: "UAND" } });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("creates a plain user, keeping the email when nobody else has it", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.user.findMany).mockResolvedValue([]);
    vi.mocked(prisma.user.create).mockResolvedValue({ id: "user-9" } as any);

    const result = await userService.grantAccess("UCEO", "The CEO", "ceo@example.com");

    expect(result.created).toBe(true);
    expect(prisma.user.create).toHaveBeenCalledWith({
      data: { slackUserId: "UCEO", displayName: "The CEO", bitbucketEmail: "ceo@example.com" },
    });
  });
});

describe("Slack sign-in callback alerts", () => {
  let server: Server;
  let base: string;
  let notify: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    configureAuth();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const alerts = await import("../src/auth/access-alerts.js");
    notify = vi.spyOn(alerts, "notifyAdminsOfSignInProblem").mockResolvedValue() as any;
    const { createAuthRouter } = await import("../src/auth/auth.router.js");
    const app = express();
    app.use("/auth", createAuthRouter());
    ({ server, base } = await listen(app));
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  function signedState(nonce = "nonce-1") {
    const state = encodeSignedToken({ nonce, returnTo: "/dashboard", exp: Math.floor(Date.now() / 1000) + 60 }, SECRET);
    return { state, cookie: `pr_tracker_oauth=${nonce}` };
  }

  it("alerts when the person cancels on Slack", async () => {
    await fetch(`${base}/auth/slack/callback?error=access_denied`);
    expect(notify).toHaveBeenCalledWith({ kind: "CANCELLED", detail: "access_denied" }, expect.objectContaining({ ip: expect.any(String) }));
  });

  it("alerts on a missing or forged state", async () => {
    await fetch(`${base}/auth/slack/callback?code=abc&state=forged`);
    expect(notify).toHaveBeenCalledWith({ kind: "EXPIRED" }, expect.anything());
  });

  it("alerts with the identity when the Slack account is unknown", async () => {
    vi.mocked(exchangeCodeForIdentity).mockResolvedValue({
      slackUserId: "UCEO",
      teamId: "TOURS",
      displayName: "The CEO",
      email: "ceo@example.com",
    });
    vi.spyOn(userService, "findBySlackIdentity").mockResolvedValue(null);
    const { state, cookie } = signedState();

    const response = await fetch(`${base}/auth/slack/callback?code=abc&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: cookie, "CF-Connecting-IP": "203.0.113.7" },
      redirect: "manual",
    });

    expect(response.status).toBe(302);
    expect(notify).toHaveBeenCalledWith(
      { kind: "UNLINKED", slackUserId: "UCEO", displayName: "The CEO", email: "ceo@example.com" },
      expect.objectContaining({ ip: "203.0.113.7" })
    );
  });

  it("refuses and alerts on another workspace", async () => {
    vi.mocked(exchangeCodeForIdentity).mockResolvedValue({
      slackUserId: "UX",
      teamId: "TOTHER",
      displayName: "Stranger",
      email: null,
    });
    const find = vi.spyOn(userService, "findBySlackIdentity");
    const { state, cookie } = signedState();

    const response = await fetch(`${base}/auth/slack/callback?code=abc&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: cookie },
    });

    expect(response.status).toBe(403);
    expect(find).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "WRONG_WORKSPACE", teamId: "TOTHER" }), expect.anything());
  });

  it("uses the bot's workspace when SLACK_TEAM_ID is not set, and fails closed if unknown", async () => {
    vi.spyOn(config.slack, "teamId", "get").mockReturnValue("");
    vi.spyOn(slackService, "workspaceTeamId").mockResolvedValue(null);
    vi.mocked(exchangeCodeForIdentity).mockResolvedValue({ slackUserId: "U1", teamId: "TOURS", displayName: "T", email: null });
    const { state, cookie } = signedState();

    const response = await fetch(`${base}/auth/slack/callback?code=abc&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: cookie },
    });

    expect(response.status).toBe(503);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: "SLACK_ERROR" }), expect.anything());
  });
});
