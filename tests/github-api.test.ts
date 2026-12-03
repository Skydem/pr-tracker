import { describe, it, expect, vi } from "vitest";

describe("nextPageUrl", () => {
  it("follows rel=next in GitHub's Link header", async () => {
    const { nextPageUrl } = await vi.importActual<typeof import("../src/services/github-api.service.js")>(
      "../src/services/github-api.service.js"
    );

    expect(
      nextPageUrl(
        '<https://api.github.com/repositories/1/pulls/2/commits?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/1/pulls/2/commits?per_page=100&page=3>; rel="last"'
      )
    ).toBe("https://api.github.com/repositories/1/pulls/2/commits?per_page=100&page=2");
    expect(nextPageUrl('<https://api.github.com/x?page=1>; rel="prev"')).toBeNull();
    expect(nextPageUrl(null)).toBeNull();
  });
});
