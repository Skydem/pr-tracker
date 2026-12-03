import { spawn, type ChildProcess } from "node:child_process";
import { config } from "../config/env.js";

export const AI_REVIEW_MODEL = "opus";
export const AI_REVIEW_EFFORT = "medium";

const BASE_ALLOWED_TOOLS = ["Read", "Grep", "Glob", "LS", "Agent", "Task", "Skill", "TodoWrite"];

const DISALLOWED_TOOLS = [
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
];

const HEADLESS_SYSTEM_PROMPT = [
  "You are running headless: nobody will read or answer questions in this session, and your final message is only stored, never shown to the author.",
  "Never stop to ask for confirmation or clarification — decide yourself and finish the review.",
  "If the diff is too large to review exhaustively (e.g. a branch integration with hundreds of files), scope the review down on your own judgement, review that scope, and state in the posted comment(s) what you covered and what you skipped.",
].join(" ");

const SUMMARY_MAX_CHARS = 20_000;
const STDERR_TAIL_CHARS = 2_000;
const SIGKILL_GRACE_MS = 10_000;

export interface ReviewTarget {
  workspaceSlug: string;
  repositorySlug: string;
  number: number;
}

export type ReviewRunResult =
  | { ok: true; summary: string; costUsd: number | null; turns: number | null; sessionId: string | null }
  | { ok: false; error: string; summary: string | null };

export interface ReviewRunner {
  run(target: ReviewTarget): Promise<ReviewRunResult>;
}

interface ClaudePrintResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  num_turns?: number;
  session_id?: string;
  permission_denials?: { tool_name?: string; tool_input?: { command?: string } }[];
}

export class ClaudeReviewRunner implements ReviewRunner {
  run(target: ReviewTarget): Promise<ReviewRunResult> {
    const bin = config.aiReview.claudeBin;
    const timeoutMs = config.aiReview.timeoutMinutes * 60_000;

    return new Promise((resolve) => {
      const child = spawn(bin, this.buildArgs(target), {
        cwd: config.aiReview.repoPath,
        env: this.childEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });

      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child, "SIGTERM");
        setTimeout(() => killProcessGroup(child, "SIGKILL"), SIGKILL_GRACE_MS).unref();
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS);
      });

      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ ok: false, error: `Could not start ${bin}: ${error.message}`, summary: null });
      });

      child.on("close", (code, signal) => {
        clearTimeout(timer);
        resolve(this.interpret({ code, signal, stdout, stderr, timedOut }));
      });
    });
  }

  buildArgs(target: ReviewTarget): string[] {
    return [
      "--print",
      "--model",
      AI_REVIEW_MODEL,
      "--effort",
      AI_REVIEW_EFFORT,
      "--plugin-dir",
      config.aiReview.pluginPath,
      "--strict-mcp-config",
      "--append-system-prompt",
      HEADLESS_SYSTEM_PROMPT,
      "--output-format",
      "json",
      "--allowedTools",
      this.allowedTools(target).join(","),
      "--disallowedTools",
      DISALLOWED_TOOLS.join(","),
      "--",
      this.prompt(target),
    ];
  }

  prompt(target: ReviewTarget): string {
    return `${config.aiReview.command} ${target.workspaceSlug}/${target.repositorySlug}/${target.number}`;
  }

  allowedTools(target: ReviewTarget): string[] {
    const repo = `${target.workspaceSlug}/${target.repositorySlug}`;
    const pull = `repos/${repo}/pulls/${target.number}`;
    return [
      ...BASE_ALLOWED_TOOLS,
      `Bash(gh pr view ${target.number} --repo ${repo}:*)`,
      `Bash(gh pr diff ${target.number} --repo ${repo}:*)`,
      `Bash(gh api ${pull}:*)`,
      `Bash(gh api ${pull}/comments:*)`,
      `Bash(gh api ${pull}/files:*)`,
      `Bash(gh api ${pull}/commits:*)`,
      `Bash(gh api ${pull}/reviews:*)`,
      `Bash(gh api repos/${repo}/issues/${target.number}/comments:*)`,
    ];
  }

  childEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      GH_TOKEN: config.aiReview.githubToken,
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_SPINNER_DISABLED: "1",
    };
  }

  private interpret(run: {
    code: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
  }): ReviewRunResult {
    const parsed = parsePrintResult(run.stdout);
    const summary = parsed?.result ? parsed.result.slice(0, SUMMARY_MAX_CHARS) : null;

    if (run.timedOut) {
      return {
        ok: false,
        error: `Timed out after ${config.aiReview.timeoutMinutes} minutes`,
        summary,
      };
    }

    if (run.code !== 0) {
      const detail = run.stderr.trim() || summary || `exit code ${run.code ?? run.signal}`;
      return { ok: false, error: detail.slice(-STDERR_TAIL_CHARS), summary };
    }

    if (parsed === null) {
      return { ok: false, error: "Claude produced no parsable result", summary: null };
    }

    if (parsed.is_error || (parsed.subtype !== undefined && parsed.subtype !== "success")) {
      return {
        ok: false,
        error: summary ?? parsed.subtype ?? "Claude reported an error",
        summary,
      };
    }

    const denials = parsed.permission_denials ?? [];
    if (denials.length > 0) {
      const denied = denials.map((denial) => denial.tool_input?.command ?? denial.tool_name ?? "unknown").join("; ");
      return {
        ok: false,
        error: `Claude was denied ${denials.length} tool call(s), so the review may be incomplete: ${denied}`.slice(0, STDERR_TAIL_CHARS),
        summary,
      };
    }

    return {
      ok: true,
      summary: summary ?? "",
      costUsd: typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : null,
      turns: typeof parsed.num_turns === "number" ? parsed.num_turns : null,
      sessionId: typeof parsed.session_id === "string" ? parsed.session_id : null,
    };
  }
}

function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return;

  try {
    if (child.pid === undefined) throw new Error("no pid");
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

function parsePrintResult(stdout: string): ClaudePrintResult | null {
  const trimmed = stdout.trim();
  if (trimmed === "") return null;

  try {
    return JSON.parse(trimmed) as ClaudePrintResult;
  } catch {
    const lastLine = trimmed.split("\n").reverse().find((line) => line.startsWith("{"));
    if (!lastLine) return null;
    try {
      return JSON.parse(lastLine) as ClaudePrintResult;
    } catch {
      return null;
    }
  }
}
