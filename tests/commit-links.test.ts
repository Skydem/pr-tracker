import { describe, it, expect } from "vitest";
import {
  branchMatchesIssueKey,
  commitsInRange,
  extractIssueKey,
  linkForCommitSpan,
  parseCommitLink,
  patchKeys,
  repoRefOf,
} from "../src/utils/commit-links.js";

const repo = { workspace: "shiplink", repo: "shiplink" };

describe("parseCommitLink", () => {
  it("parses a single commit link", () => {
    expect(
      parseCommitLink("https://github.com/shiplink/shiplink/commit/3ef7f6855d8b8c3238d0ee8b09b3f81c408e5ef3")
    ).toEqual({
      kind: "commit",
      workspace: "shiplink",
      repo: "shiplink",
      hash: "3ef7f6855d8b8c3238d0ee8b09b3f81c408e5ef3",
      prId: null,
    });
  });

  it("parses a pull request commit range as base..head", () => {
    expect(
      parseCommitLink("https://github.com/shiplink/shiplink/pull/2088/files/2d4f2de3c137..71648c9433d4")
    ).toEqual({
      kind: "range",
      workspace: "shiplink",
      repo: "shiplink",
      prId: 2088,
      headHash: "71648c9433d4",
      baseHash: "2d4f2de3c137",
    });
  });

  it("accepts the new changes view and three-dot ranges", () => {
    expect(
      parseCommitLink("https://github.com/shiplink/shiplink/pull/2088/changes/2d4f2de3c137...71648c9433d4")
    ).toMatchObject({ kind: "range", prId: 2088, headHash: "71648c9433d4", baseHash: "2d4f2de3c137" });
  });

  it("parses a compare link without a pull request number", () => {
    expect(parseCommitLink("https://github.com/shiplink/shiplink/compare/2d4f2de3c137...71648c9433d4")).toMatchObject({
      kind: "range",
      prId: null,
      headHash: "71648c9433d4",
      baseHash: "2d4f2de3c137",
    });
  });

  it("parses a commit inside a pull request", () => {
    expect(parseCommitLink("https://github.com/shiplink/shiplink/pull/2088/commits/71648c9433d4")).toMatchObject({
      kind: "commit",
      prId: 2088,
      hash: "71648c9433d4",
    });
  });

  it("accepts Slack-escaped links and trailing fragments", () => {
    expect(parseCommitLink("<https://github.com/shiplink/shiplink/commit/3ef7f6855d8b#diff-abc|label>")).toMatchObject({
      kind: "commit",
      hash: "3ef7f6855d8b",
    });
  });

  it("rejects links that are not GitHub commits", () => {
    expect(parseCommitLink("https://bitbucket.org/shiplink/shiplink/commits/3ef7f6855d8b")).toBeNull();
    expect(parseCommitLink("https://github.com/shiplink/shiplink/pull/2088")).toBeNull();
    expect(parseCommitLink("https://github.com/shiplink/shiplink/commit/abc")).toBeNull();
    expect(parseCommitLink("not a link")).toBeNull();
  });
});

describe("commitsInRange", () => {
  const chain = [
    { hash: "aaaa1111aaaa1111", parentHash: "base0000base0000", position: 0 },
    { hash: "bbbb2222bbbb2222", parentHash: "aaaa1111aaaa1111", position: 1 },
    { hash: "cccc3333cccc3333", parentHash: "bbbb2222bbbb2222", position: 2 },
  ];

  it("walks from the head back to the exclusive base", () => {
    expect(commitsInRange(chain, "cccc3333", "aaaa1111").map((c) => c.hash)).toEqual([
      "bbbb2222bbbb2222",
      "cccc3333cccc3333",
    ]);
  });

  it("covers a single commit when the base is its parent", () => {
    expect(commitsInRange(chain, "cccc3333", "bbbb2222").map((c) => c.hash)).toEqual(["cccc3333cccc3333"]);
  });

  it("takes the whole branch when the base is outside the pull request", () => {
    expect(commitsInRange(chain, "cccc3333", "base0000")).toHaveLength(3);
  });

  it("finds nothing when the head is unknown", () => {
    expect(commitsInRange(chain, "dddd4444", "aaaa1111")).toEqual([]);
  });
});

describe("linkForCommitSpan", () => {
  const oldest = { hash: "aaaa1111aaaa1111aaaa", parentHash: "bace0000bace0000bace" };
  const head = { hash: "cccc3333cccc3333cccc", parentHash: "bbbb2222bbbb2222bbbb" };

  it("links a single commit inside its pull request by its full hash", () => {
    expect(linkForCommitSpan(repo, 2088, head, head)).toBe(
      "https://github.com/shiplink/shiplink/pull/2088/commits/cccc3333cccc3333cccc"
    );
  });

  it("links a range as parent-of-oldest..head with full hashes", () => {
    expect(linkForCommitSpan(repo, 2088, oldest, head)).toBe(
      "https://github.com/shiplink/shiplink/pull/2088/files/bace0000bace0000bace..cccc3333cccc3333cccc"
    );
  });

  it("round-trips through the parser and the range walk", () => {
    const commits = [
      { ...oldest, position: 0 },
      { hash: "bbbb2222bbbb2222bbbb", parentHash: oldest.hash, position: 1 },
      { ...head, position: 2 },
    ];
    const parsed = parseCommitLink(linkForCommitSpan(repo, 2088, commits[1]!, head));
    expect(parsed?.kind).toBe("range");
    if (parsed?.kind !== "range") return;
    expect(commitsInRange(commits, parsed.headHash, parsed.baseHash).map((c) => c.position)).toEqual([1, 2]);
  });
});

describe("issue keys", () => {
  it("reads the bracketed key from a commit message", () => {
    expect(extractIssueKey("[SHIP-467] fixes after review 02.11.2026\n")).toBe("SHIP-467");
    expect(extractIssueKey("chore: bump deps")).toBeNull();
  });

  it("matches the key against the branch without confusing longer numbers", () => {
    expect(branchMatchesIssueKey("feature/SHIP-467", "SHIP-467")).toBe(true);
    expect(branchMatchesIssueKey("feature/ship-467-extra", "SHIP-467")).toBe(true);
    expect(branchMatchesIssueKey("feature/SHIP-4670", "SHIP-467")).toBe(false);
    expect(branchMatchesIssueKey("feature/SHIP-46", "SHIP-467")).toBe(false);
  });
});

describe("patchKeys", () => {
  const commit = (message: string, authorRaw = "Tomasz Torbus <tomasz.torbus@shiplink.se>") => ({ message, authorRaw });

  it("gives a rebased commit the same key as the original", () => {
    expect(patchKeys([commit("[SHIP-1] a"), commit("[SHIP-1] b")])).toEqual(
      patchKeys([commit("[SHIP-1] a\n"), commit("[SHIP-1] b", "Tomasz <TOMASZ.TORBUS@shiplink.se>")])
    );
  });

  it("keeps repeated messages apart by their order", () => {
    const [first, second] = patchKeys([commit("[SHIP-1] fixes"), commit("[SHIP-1] fixes")]);
    expect(first).not.toBe(second);
  });

  it("gives a newly pushed duplicate message a fresh key", () => {
    const before = patchKeys([commit("[SHIP-1] fixes")]);
    const after = patchKeys([commit("[SHIP-1] fixes"), commit("[SHIP-1] fixes")]);
    expect(after[0]).toBe(before[0]);
    expect(before).not.toContain(after[1]);
  });
});

describe("repoRefOf", () => {
  it("prefers the URL slug over the display name", () => {
    expect(
      repoRefOf({
        url: "https://github.com/Shiplink/shiplink/pull/2088",
        workspaceSlug: "Shiplink",
        repositorySlug: "Shiplink",
      })
    ).toEqual({ workspace: "shiplink", repo: "shiplink" });
  });
});
