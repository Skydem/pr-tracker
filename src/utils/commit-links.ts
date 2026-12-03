import { createHash } from "node:crypto";

const GITHUB_HOST = "https://github.com";
const SHORT_HASH_LENGTH = 12;
const MIN_HASH_PREFIX_LENGTH = 7;

export interface RepoRef {
  workspace: string;
  repo: string;
}

export type ParsedCommitLink =
  | { kind: "commit"; workspace: string; repo: string; hash: string; prId: number | null }
  | { kind: "range"; workspace: string; repo: string; prId: number | null; headHash: string; baseHash: string };

export interface LinkableCommit {
  hash: string;
  parentHash: string | null;
}

export interface ChainCommit extends LinkableCommit {
  position: number;
}

export function parseCommitLink(input: string): ParsedCommitLink | null {
  const cleaned = input.trim().replace(/^<|>$/g, "").split("|")[0]!.trim();

  let url: URL;
  try {
    url = new URL(cleaned);
  } catch {
    return null;
  }

  if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return null;

  const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const [workspace, repo, section, ...rest] = segments;
  if (!workspace || !repo || !section) return null;

  if ((section === "commit" || section === "commits") && rest[0] && isHash(rest[0])) {
    return { kind: "commit", workspace, repo, hash: rest[0].toLowerCase(), prId: null };
  }

  if (section === "compare" && rest[0]) {
    const range = parseRange(rest.join("/"));
    return range ? { kind: "range", workspace, repo, prId: null, ...range } : null;
  }

  if (section !== "pull" || rest.length < 1) return null;

  const prId = Number.parseInt(rest[0]!, 10);
  if (!Number.isFinite(prId)) return null;

  const view = rest[1];
  const target = rest[2];
  if (!target || (view !== "commits" && view !== "files" && view !== "changes")) return null;

  if (isHash(target)) {
    return { kind: "commit", workspace, repo, hash: target.toLowerCase(), prId };
  }

  const range = parseRange(target);
  return range ? { kind: "range", workspace, repo, prId, ...range } : null;
}

function parseRange(value: string): { headHash: string; baseHash: string } | null {
  const range = value.match(/^([0-9a-f]+)\.{2,3}([0-9a-f]+)$/i);
  if (!range || !isHash(range[1]!) || !isHash(range[2]!)) return null;
  return { baseHash: range[1]!.toLowerCase(), headHash: range[2]!.toLowerCase() };
}

function isHash(value: string): boolean {
  return value.length >= MIN_HASH_PREFIX_LENGTH && /^[0-9a-f]+$/i.test(value);
}

export function hashMatches(fullHash: string, prefix: string): boolean {
  return fullHash.toLowerCase().startsWith(prefix.toLowerCase());
}

export function repoRefOf(pr: {
  url: string | null;
  workspaceSlug: string;
  repositorySlug: string;
}): RepoRef {
  const match = pr.url?.match(/github\.com\/([^/]+)\/([^/]+)\//);
  if (match) return { workspace: match[1]!.toLowerCase(), repo: match[2]!.toLowerCase() };
  return { workspace: pr.workspaceSlug.toLowerCase(), repo: pr.repositorySlug.toLowerCase() };
}

export function isSameRepo(a: RepoRef, b: RepoRef): boolean {
  return a.workspace.toLowerCase() === b.workspace.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}

export function shortHash(hash: string): string {
  return hash.slice(0, SHORT_HASH_LENGTH);
}

export function commitLink(repo: RepoRef, hash: string): string {
  return `${GITHUB_HOST}/${repo.workspace}/${repo.repo}/commit/${hash}`;
}

export function pullCommitLink(repo: RepoRef, prId: number, hash: string): string {
  return `${GITHUB_HOST}/${repo.workspace}/${repo.repo}/pull/${prId}/commits/${hash}`;
}

export function rangeLink(repo: RepoRef, prId: number, headHash: string, baseHash: string): string {
  return `${GITHUB_HOST}/${repo.workspace}/${repo.repo}/pull/${prId}/files/${baseHash}..${headHash}`;
}

export function linkForCommitSpan(
  repo: RepoRef,
  prId: number,
  oldest: LinkableCommit,
  newest: LinkableCommit
): string {
  if (oldest.hash === newest.hash || oldest.parentHash === null) return pullCommitLink(repo, prId, oldest.hash);
  return rangeLink(repo, prId, newest.hash, oldest.parentHash);
}

export function commitsInRange<T extends ChainCommit>(
  commits: T[],
  headPrefix: string,
  basePrefix: string
): T[] {
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const head = commits.find((commit) => hashMatches(commit.hash, headPrefix));
  if (!head) return [];

  const collected: T[] = [];
  const visited = new Set<string>();
  let current: T | undefined = head;

  while (current && !visited.has(current.hash) && !hashMatches(current.hash, basePrefix)) {
    visited.add(current.hash);
    collected.push(current);
    current = current.parentHash ? byHash.get(current.parentHash) : undefined;
  }

  return collected.sort((a, b) => a.position - b.position);
}

export function extractIssueKey(message: string): string | null {
  const bracketed = message.match(/\[([A-Z][A-Z0-9]+-\d+)\]/i);
  if (bracketed) return bracketed[1]!.toUpperCase();
  const bare = message.match(/\b([A-Z][A-Z0-9]+-\d+)\b/);
  return bare ? bare[1]!.toUpperCase() : null;
}

export function branchMatchesIssueKey(branch: string, issueKey: string): boolean {
  const escaped = issueKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^0-9])`, "i").test(branch);
}

export function firstLine(message: string): string {
  return message.split("\n")[0]!.trim();
}

export function authorName(authorRaw: string): string {
  return authorRaw.replace(/\s*<[^>]*>\s*$/, "").trim() || authorRaw;
}

export function patchKeys(commits: { message: string; authorRaw: string }[]): string[] {
  const occurrences = new Map<string, number>();

  return commits.map((commit) => {
    const identity = `${normalizeAuthor(commit.authorRaw)}\u0000${commit.message.trim()}`;
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    return createHash("sha1").update(`${identity}\u0000${occurrence}`).digest("hex");
  });
}

function normalizeAuthor(authorRaw: string): string {
  const email = authorRaw.match(/<([^>]+)>/);
  return (email ? email[1]! : authorRaw).trim().toLowerCase();
}
