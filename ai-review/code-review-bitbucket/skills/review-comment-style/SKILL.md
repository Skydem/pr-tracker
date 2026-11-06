---
name: review-comment-style
description: How to write a pull request review comment so it reads like a short note from a senior colleague. Load it before posting any review comment to Bitbucket.
---

# Review comment style

A review comment is read by a busy developer between other tasks. It should say the problem, why it happens, and what to do, in the fewest words that are still precise. Write it the way a senior colleague would type it into the PR: plain, direct and specific.

## Shape

One paragraph, two or three sentences, roughly 40–70 words. Hard ceiling: 90 words.

1. **The problem and its consequence**, in one clause. Lead with the effect a person would care about, not the mechanism.
2. **The cause**: the specific code path that makes it happen. Name functions and fields in backticks. Chain the reasons with "because", "so" and "and" instead of separate sentences.
3. **The fix**: one short imperative suggestion. If there are two reasonable options, give both joined with "or".

No title line, no headings, no bullet points, no bold. Then a blank line and the attribution line `_Created with Claude Code_`.

## Rules

- State it, don't build up to it. No "The X is clearly the intent, but…", no "Worth noting…", no "The loop is closed."
- Don't narrate a before/after story ("Pre-PR this was skipped… Post-PR…"). Put the failure scenario into the cause clause in a few words ("one stale unbooked order", "an empty cart").
- Mention a concrete value only when it is the point (a hardcoded date, a wrong constant). Otherwise leave it out.
- Don't restate what the code does line by line. The reader has the diff open next to the comment.
- Don't hedge ("it seems", "might potentially", "I think") and don't praise. If it is uncertain, say what would make it fail ("if `x` is null, …").
- Don't explain that it is a bug or rate its severity. The ranking already did that.
- For a convention violation, name the file and quote only the rule's key words: `CLAUDE.md: "never add comments"`.
- Use plain words: "never", "every run", "forever", "drops", "crashes", "double-charges". Avoid "leveraging", "ensure", "robust", "it's important to", em-dash chains.
- Write in the same language as the codebase and the PR (English unless the PR is clearly written in another language).

## Example

Too long:

> **The organization-wide block is self-perpetuating: one abandoned unbooked order stops all collective invoicing for that org forever**
>
> The org-wide scope is clearly the intent, but there is no recency bound and no way out. loadOrders() is bounded only by the configured order status and ThresholdDateTrait::getThresholdDate() = new \DateTime('2024-05-27 00:00:00'), and the only thing that would drop a blocking order from the set is a payment_transaction_id written by updateOrders() — unreachable for an organization this method unsets before chunking. The loop is closed.
>
> Failure: a customer created an order in 2024 whose booking was never completed (booked = 0). Pre-PR that single order was skipped each run and the org's other orders were invoiced. Post-PR, every group of that organization is unset on every run indefinitely, so the org is never billed again and the only signal is this warning log. Worth bounding the blocking query by order age (or restricting it to the orders actually being invoiced this run) and escalating beyond a log line.

Right:

> One stale unbooked order blocks the org's invoicing forever: the blocking order never gets a `payment_transaction_id` because the org is unset before `updateOrders()`, and `loadOrders()` has no recency bound, so it reappears every run. Bound the blocking check by order age, or limit it to orders invoiced this run, and alert beyond a log line.
>
> _Created with Claude Code_

## Before posting

Reread the comment and cut every word that doesn't change what the reader would do. If it is over 90 words, or has more than three sentences, shorten it again.
