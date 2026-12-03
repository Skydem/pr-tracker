import { prisma } from "../src/db/client.js";

const dryRun = process.argv.includes("--dry-run");

async function main(): Promise<void> {
  const open = await prisma.pullRequest.findMany({
    where: { provider: "BITBUCKET", state: "OPEN" },
    select: { id: true, bitbucketId: true, repositorySlug: true, title: true },
    orderBy: [{ repositorySlug: "asc" }, { bitbucketId: "asc" }],
  });

  for (const pr of open) {
    console.log(`${pr.repositorySlug} #${pr.bitbucketId} ${pr.title}`);
  }

  if (dryRun) {
    console.log(`\n${open.length} open Bitbucket PR(s) would be closed (dry run, nothing written)`);
    return;
  }

  const { count } = await prisma.pullRequest.updateMany({
    where: { id: { in: open.map((pr) => pr.id) } },
    data: { state: "DECLINED" },
  });
  console.log(`\nClosed ${count} Bitbucket PR(s) as DECLINED`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
