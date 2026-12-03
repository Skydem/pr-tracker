import { describe, it, expect } from "vitest";
import { escapedMentionId, parseQuotedArgs } from "../src/utils/slack-args.js";

describe("parseQuotedArgs", () => {
  it("keeps a straight-quoted name together", () => {
    expect(parseQuotedArgs('marek-miernik-se "Marek Miernik"')).toEqual(["marek-miernik-se", "Marek Miernik"]);
  });

  it("accepts the curly quotes Slack autocorrects to", () => {
    expect(parseQuotedArgs("marek-miernik-se “Marek Miernik”")).toEqual(["marek-miernik-se", "Marek Miernik"]);
    expect(parseQuotedArgs("login „Jan Kowalski”")).toEqual(["login", "Jan Kowalski"]);
  });

  it("splits unquoted words", () => {
    expect(parseQuotedArgs("login @marek")).toEqual(["login", "@marek"]);
  });
});

describe("escapedMentionId", () => {
  it("reads escaped Slack mentions", () => {
    expect(escapedMentionId("<@U123ABC|marek>")).toBe("U123ABC");
    expect(escapedMentionId("<@U123ABC>")).toBe("U123ABC");
  });

  it("ignores plain handles", () => {
    expect(escapedMentionId("@marek")).toBeNull();
  });
});
