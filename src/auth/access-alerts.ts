import type { App } from "@slack/bolt";
import type { KnownBlock } from "@slack/types";
import { config } from "../config/env.js";
import { isAdminSlackUser } from "../utils/admin.js";
import { slackService } from "../services/slack.service.js";
import { userService } from "../services/user.service.js";

export const GRANT_ACCESS_ACTION = "grant_dashboard_access";

const DEDUPE_WINDOW_MS = 15 * 60 * 1000;
const USER_AGENT_CHARS = 120;

export type SignInProblem =
  | { kind: "UNLINKED"; slackUserId: string; displayName: string; email: string | null }
  | { kind: "WRONG_WORKSPACE"; slackUserId: string; displayName: string; email: string | null; teamId: string | null }
  | { kind: "SLACK_ERROR"; detail: string }
  | { kind: "CANCELLED"; detail: string }
  | { kind: "EXPIRED" };

export interface RequestOrigin {
  ip: string;
  userAgent: string;
}

interface GrantPayload {
  slackUserId: string;
  displayName: string;
  email: string | null;
}

const recentAlerts = new Map<string, number>();

export function resetSignInAlertsForTests(): void {
  recentAlerts.clear();
}

function dedupeKey(problem: SignInProblem, origin: RequestOrigin): string {
  return "slackUserId" in problem ? `${problem.kind}:${problem.slackUserId}` : `${problem.kind}:${origin.ip}`;
}

function shouldSend(key: string, now: number): boolean {
  for (const [entry, sentAt] of recentAlerts) {
    if (now - sentAt > DEDUPE_WINDOW_MS) recentAlerts.delete(entry);
  }
  if (recentAlerts.has(key)) return false;
  recentAlerts.set(key, now);
  return true;
}

function who(problem: { slackUserId: string; displayName: string; email: string | null }): string {
  const email = problem.email ? ` (${problem.email})` : "";
  return `*${problem.displayName}*${email}, Slack id \`${problem.slackUserId}\``;
}

function describe(problem: SignInProblem): { headline: string; body: string } {
  switch (problem.kind) {
    case "UNLINKED":
      return {
        headline: "Someone without access signed in to PR Tracker",
        body: `<@${problem.slackUserId}> — ${who(problem)} — signed in with Slack, but PR Tracker does not know them, so they were refused. If they should see the dashboard (e.g. they do not code), grant access below.`,
      };
    case "WRONG_WORKSPACE":
      return {
        headline: "Sign-in from another Slack workspace was refused",
        body: `${who(problem)} from workspace \`${problem.teamId ?? "unknown"}\` tried to sign in to PR Tracker.`,
      };
    case "SLACK_ERROR":
      return {
        headline: "PR Tracker sign-in failed",
        body: `Slack could not confirm who was signing in: \`${problem.detail}\`.`,
      };
    case "CANCELLED":
      return {
        headline: "PR Tracker sign-in was not completed",
        body: `Slack returned \`${problem.detail}\` (the person cancelled, or Slack refused access).`,
      };
    case "EXPIRED":
      return {
        headline: "PR Tracker sign-in link expired or was tampered with",
        body: "The callback had a missing, expired or invalid state (an old tab, a blocked cookie, or a forged request).",
      };
  }
}

export function buildSignInAlert(problem: SignInProblem, origin: RequestOrigin, at: Date): { blocks: KnownBlock[]; text: string } {
  const { headline, body } = describe(problem);
  const userAgent = origin.userAgent.length > USER_AGENT_CHARS ? `${origin.userAgent.slice(0, USER_AGENT_CHARS)}…` : origin.userAgent;

  const blocks: KnownBlock[] = [
    { type: "section", text: { type: "mrkdwn", text: `:lock: *${headline}*\n${body}` } },
    {
      type: "context",
      elements: [
        { type: "mrkdwn", text: `IP \`${origin.ip}\` · ${at.toISOString()} · ${userAgent || "no user agent"}` },
      ],
    },
  ];

  if (problem.kind === "UNLINKED") {
    const payload: GrantPayload = {
      slackUserId: problem.slackUserId,
      displayName: problem.displayName,
      email: problem.email,
    };
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Grant access" },
          style: "primary",
          action_id: GRANT_ACCESS_ACTION,
          value: JSON.stringify(payload),
          confirm: {
            title: { type: "plain_text", text: "Grant access?" },
            text: { type: "mrkdwn", text: `${problem.displayName} will be able to see every pull request on the dashboard.` },
            confirm: { type: "plain_text", text: "Grant" },
            deny: { type: "plain_text", text: "Cancel" },
          },
        },
      ],
    });
  }

  return { blocks, text: headline };
}

export async function notifyAdminsOfSignInProblem(
  problem: SignInProblem,
  origin: RequestOrigin,
  now: Date = new Date()
): Promise<void> {
  console.warn(`[Auth] Sign-in problem ${problem.kind} from ${origin.ip}`);

  if (!shouldSend(dedupeKey(problem, origin), now.getTime())) return;

  if (config.slack.adminUserIds.length === 0) {
    console.warn("[Auth] No SLACK_ADMIN_USER_ID set: nobody is told about failed sign-ins");
    return;
  }

  const { blocks, text } = buildSignInAlert(problem, origin, now);
  await Promise.all(config.slack.adminUserIds.map((adminId) => slackService.sendDM(adminId, blocks, text)));
}

function parseGrantPayload(raw: unknown): GrantPayload | null {
  if (typeof raw !== "string") return null;
  try {
    const value = JSON.parse(raw) as Partial<GrantPayload>;
    if (typeof value.slackUserId !== "string" || typeof value.displayName !== "string") return null;
    return {
      slackUserId: value.slackUserId,
      displayName: value.displayName,
      email: typeof value.email === "string" ? value.email : null,
    };
  } catch {
    return null;
  }
}

export function registerGrantAccessAction(app: App): void {
  app.action(GRANT_ACCESS_ACTION, async ({ ack, body, action, respond }) => {
    await ack();

    if (!isAdminSlackUser(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "Only an admin can grant access." });
      return;
    }

    const payload = parseGrantPayload("value" in action ? action.value : null);
    if (!payload) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "That button is broken; use `/pr admin link` instead." });
      return;
    }

    const { user, created } = await userService.grantAccess(payload.slackUserId, payload.displayName, payload.email);
    console.log(`[Auth] ${body.user.id} granted dashboard access to ${payload.slackUserId} (user ${user.id}, created: ${created})`);

    await respond({
      replace_original: true,
      text: `:white_check_mark: <@${body.user.id}> granted PR Tracker access to <@${payload.slackUserId}> (${user.displayName}).`,
    });

    const link = config.auth.publicUrl ? `${config.auth.publicUrl}/dashboard` : "the PR Tracker dashboard";
    await slackService.sendDM(
      payload.slackUserId,
      [{ type: "section", text: { type: "mrkdwn", text: `You now have access to PR Tracker: ${link}` } }],
      "You now have access to PR Tracker"
    );
  });
}
