const QUOTES = "\"“”„«»";
const QUOTED_OR_WORD = new RegExp(`[${QUOTES}]([^${QUOTES}]+)[${QUOTES}]|(\\S+)`, "g");

export function parseQuotedArgs(input: string): string[] {
  const args: string[] = [];
  for (const match of input.matchAll(QUOTED_OR_WORD)) {
    args.push((match[1] ?? match[2]!).trim());
  }
  return args;
}

export function escapedMentionId(arg: string): string | null {
  const match = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/i.exec(arg);
  return match ? match[1]! : null;
}
