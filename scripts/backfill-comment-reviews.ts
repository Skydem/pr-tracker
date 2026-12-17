import { prisma } from "../src/db/client.js";
import { githubApiService } from "../src/services/github-api.service.js";
import { isBot } from "../src/github/pull-request.js";

const dryRun = process.argv.includes("--dry-run");

const REVIEW_EVENTS = ["PR_APPROVED", "PR_CHANGES_REQUESTED", "PR_RE_REVIEW_REQUESTED"] as const;

async function main(): Promise<void> {
  const open = await prisma.pullRequest.findMany({
    where: { provider: "GITHUB", state: "OPEN" },
    include: { reviewers: { include: { user: true } } },
    orderBy: [{ repositorySlug: "asc" }, { bitbucketId: "asc" }],
  });

  let logged = 0;
  let handedBack = 0;

  for (const pr of open) {
    const reviews = await githubApiService.getPullRequestReviews(pr.workspaceSlug, pr.repositorySlug, pr.bitbucketId);

    for (const reviewer of pr.reviewers) {
      if (reviewer.userId === pr.authorId || reviewer.user.githubId === null) continue;

      const commentTimes = reviews
        .filter(
          (review) =>
            review.user !== null &&
            !isBot(review.user) &&
            review.user.id === reviewer.user.githubId &&
            review.state.toUpperCase() === "COMMENTED" &&
            review.submitted_at
        )
        .map((review) => new Date(review.submitted_at!));
      if (commentTimes.length === 0) continue;

      const existing = await prisma.pREvent.findMany({
        where: { pullRequestId: pr.id, actorId: reviewer.userId, eventType: "PR_REVIEW_COMMENTED" },
        select: { createdAt: true },
      });
      const known = new Set(existing.map((event) => event.createdAt.getTime()));
      const missing = commentTimes.filter((time) => !known.has(time.getTime()));

      for (const createdAt of missing) {
        console.log(`${pr.repositorySlug} #${pr.bitbucketId} ${reviewer.user.displayName} commented ${createdAt.toISOString()}`);
        logged += 1;
        if (dryRun) continue;
        await prisma.pREvent.create({
          data: {
            pullRequestId: pr.id,
            eventType: "PR_REVIEW_COMMENTED",
            actorId: reviewer.userId,
            payload: { reviewer: reviewer.user.displayName, source: "backfill" },
            createdAt,
          },
        });
      }

      if (reviewer.status === "APPROVED") continue;

      const latestComment = Math.max(...commentTimes.map((time) => time.getTime()));
      const laterEvent = await prisma.pREvent.findFirst({
        where: {
          pullRequestId: pr.id,
          actorId: reviewer.userId,
          eventType: { in: [...REVIEW_EVENTS] },
          createdAt: { gt: new Date(latestComment) },
        },
        select: { id: true },
      });
      if (laterEvent || reviewer.status === "CHANGES_REQUESTED") continue;

      console.log(`${pr.repositorySlug} #${pr.bitbucketId} ${reviewer.user.displayName}: PENDING -> CHANGES_REQUESTED`);
      handedBack += 1;
      if (dryRun) continue;
      await prisma.pRReviewer.update({ where: { id: reviewer.id }, data: { status: "CHANGES_REQUESTED" } });
    }
  }

  const suffix = dryRun ? " (dry run, nothing written)" : "";
  console.log(`\n${logged} comment review(s) logged, ${handedBack} reviewer(s) handed back to the author${suffix}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
