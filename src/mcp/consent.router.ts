import express, { type Request, type Response, type Router } from "express";
import { renderConsent, renderMessage } from "../dashboard/dashboard.view.js";
import { CONSENT_PATH, type McpOAuthProvider, type PendingAuthorization } from "./oauth-provider.js";

export function createConsentRouter(provider: McpOAuthProvider): Router {
  const router = express.Router();

  router.use(express.urlencoded({ extended: false }));
  router.use((_req, res, next) => {
    res.set({
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });

  router.get("/consent", async (req: Request, res: Response) => {
    const raw = req.query.req;
    const pending = provider.decodePending(raw);

    if (pending === null) {
      sendExpired(res);
      return;
    }

    const viewer = req.viewer ?? null;

    if (viewer === null) {
      const returnTo = `${CONSENT_PATH}?req=${encodeURIComponent(raw as string)}`;
      res.redirect(302, `/auth/slack?returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }

    if (viewer.userId === null) {
      sendUnlinked(res, viewer);
      return;
    }

    const client = await provider.clientsStore.getClient(pending.clientId);

    if (!client) {
      sendExpired(res);
      return;
    }

    res.type("html").send(
      renderConsent({
        requestToken: raw as string,
        redirectHost: describeRedirect(pending.redirectUri),
        clientName: client.client_name ?? null,
        viewer,
      })
    );
  });

  router.post("/consent", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { req?: unknown; decision?: unknown };
    const pending = provider.decodePending(body.req);

    if (pending === null) {
      sendExpired(res);
      return;
    }

    const viewer = req.viewer ?? null;

    if (viewer === null) {
      res
        .status(401)
        .type("html")
        .send(renderMessage("Signed out", "Sign in with Slack and start connecting again.", null));
      return;
    }

    if (body.decision !== "allow") {
      res.redirect(302, redirectWith(pending, { error: "access_denied", error_description: "The user cancelled" }));
      return;
    }

    if (viewer.userId === null) {
      sendUnlinked(res, viewer);
      return;
    }

    const client = await provider.clientsStore.getClient(pending.clientId);

    if (!client) {
      sendExpired(res);
      return;
    }

    const code = await provider.issueAuthorizationCode(pending, viewer.userId);
    console.log(`[MCP] ${viewer.displayName} connected client ${pending.clientId} (${describeRedirect(pending.redirectUri)})`);
    res.redirect(302, redirectWith(pending, { code }));
  });

  return router;
}

function redirectWith(pending: PendingAuthorization, params: Record<string, string>): string {
  const target = new URL(pending.redirectUri);
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }
  if (pending.state !== null) {
    target.searchParams.set("state", pending.state);
  }
  return target.href;
}

function describeRedirect(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    return url.host || url.protocol;
  } catch {
    return redirectUri;
  }
}

function sendExpired(res: Response): void {
  res
    .status(400)
    .type("html")
    .send(
      renderMessage(
        "Link expired",
        "This connection request is no longer valid. Start connecting again from Claude.",
        null
      )
    );
}

function sendUnlinked(res: Response, viewer: NonNullable<Request["viewer"]>): void {
  res
    .status(403)
    .type("html")
    .send(
      renderMessage(
        "Account not linked",
        "Your Slack account is not linked to a developer in PR Tracker yet. Ask an admin to run /pr admin link-github <your-github-login> @you, then try again.",
        viewer
      )
    );
}
