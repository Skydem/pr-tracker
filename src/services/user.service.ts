import { prisma } from "../db/client.js";
import type { User } from "@prisma/client";
import type { App } from "@slack/bolt";
import { findBestMatch } from "../utils/fuzzy-match.js";
import { githubApiService } from "./github-api.service.js";
import type { GitHubUser, GitHubUserProfile } from "../types/github.types.js";

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

interface SlackMember {
  id: string;
  name: string;
  real_name?: string;
  profile?: {
    real_name?: string;
    display_name?: string;
  };
  deleted?: boolean;
  is_bot?: boolean;
}

export class UserService {
  private slackApp: App | null = null;
  private slackUsersCache: SlackMember[] | null = null;
  private slackUsersCacheTime: number = 0;
  private static CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  setSlackApp(app: App) {
    this.slackApp = app;
  }

  async findOrCreateGithubUser(githubUser: GitHubUser): Promise<User> {
    const known = await prisma.user.findUnique({ where: { githubId: githubUser.id } });
    if (known) {
      const refreshed =
        known.githubLogin === githubUser.login
          ? known
          : await prisma.user.update({ where: { id: known.id }, data: { githubLogin: githubUser.login } });
      return refreshed.slackUserId ? refreshed : this.tryAutoLinkByName(refreshed);
    }

    const preLinked = await prisma.user.findFirst({
      where: { githubLogin: { equals: githubUser.login, mode: "insensitive" }, githubId: null },
    });
    if (preLinked) {
      return prisma.user.update({
        where: { id: preLinked.id },
        data: { githubId: githubUser.id, githubLogin: githubUser.login },
      });
    }

    const profile = await this.fetchProfile(githubUser.login);
    const displayName = profile?.name?.trim() || githubUser.login;
    const email = profile?.email?.trim() || null;

    const existing = await this.findUnlinkedExistingUser(displayName, githubUser.login, email);
    if (existing) {
      console.log(`[AutoLink] Attached GitHub user "${githubUser.login}" to existing user "${existing.displayName}"`);
      try {
        return await prisma.user.update({
          where: { id: existing.id },
          data: { githubId: githubUser.id, githubLogin: githubUser.login },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return prisma.user.findUniqueOrThrow({ where: { githubId: githubUser.id } });
      }
    }

    try {
      const created = await prisma.user.create({
        data: {
          githubId: githubUser.id,
          githubLogin: githubUser.login,
          bitbucketEmail: email && !(await this.isEmailTaken(email)) ? email : null,
          displayName,
        },
      });
      return this.tryAutoLinkByName(created);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return prisma.user.findUniqueOrThrow({ where: { githubId: githubUser.id } });
    }
  }

  async rememberEmail(githubId: number, email: string): Promise<void> {
    const normalized = email.trim().toLowerCase();
    if (!normalized || normalized.endsWith("@users.noreply.github.com")) return;

    const user = await prisma.user.findUnique({ where: { githubId } });
    if (!user || user.bitbucketEmail) return;
    if (await this.isEmailTaken(normalized)) return;

    await prisma.user.update({ where: { id: user.id }, data: { bitbucketEmail: normalized } });

    if (!user.slackUserId) {
      await this.tryLinkByEmail(user.id, normalized);
    }
  }

  private async tryLinkByEmail(userId: string, email: string): Promise<void> {
    if (!this.slackApp) return;
    try {
      const result = await this.slackApp.client.users.lookupByEmail({ email });
      const slackUserId = result.user?.id;
      if (!slackUserId || (await prisma.user.findUnique({ where: { slackUserId } }))) return;
      await prisma.user.update({ where: { id: userId }, data: { slackUserId } });
    } catch {
      return;
    }
  }

  private async isEmailTaken(email: string): Promise<boolean> {
    const owner = await prisma.user.findFirst({
      where: { bitbucketEmail: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    return owner !== null;
  }

  private async fetchProfile(login: string): Promise<GitHubUserProfile | null> {
    if (!githubApiService.hasCredentials()) return null;
    try {
      return await githubApiService.getUserProfile(login);
    } catch (error) {
      console.error(`[UserService] Failed to fetch GitHub profile for ${login}:`, error);
      return null;
    }
  }

  private async findUnlinkedExistingUser(
    displayName: string,
    login: string,
    email: string | null
  ): Promise<User | null> {
    const candidates = await prisma.user.findMany({ where: { githubId: null, githubLogin: null } });
    if (candidates.length === 0) return null;

    if (email) {
      const byEmail = candidates.find((user) => user.bitbucketEmail?.toLowerCase() === email.toLowerCase());
      if (byEmail) return byEmail;
    }

    const exact = candidates.find((user) => {
      const name = user.displayName.toLowerCase();
      return name === displayName.toLowerCase() || name === login.toLowerCase();
    });
    if (exact) return exact;

    if (displayName === login) return null;

    return findBestMatch(displayName, candidates, (user) => user.displayName, 0.8)?.item ?? null;
  }

  async findBySlackIdentity(
    slackUserId: string,
    email: string | null
  ): Promise<User | null> {
    const bySlackId = await prisma.user.findUnique({ where: { slackUserId } });

    if (bySlackId) {
      return bySlackId;
    }

    if (!email) {
      return null;
    }

    const byEmail = await prisma.user.findFirst({
      where: {
        bitbucketEmail: { equals: email, mode: "insensitive" },
        slackUserId: null,
      },
    });

    if (!byEmail) {
      return null;
    }

    return prisma.user.update({
      where: { id: byEmail.id },
      data: { slackUserId },
    });
  }

  // Lets someone who does not code (and so has no GitHub-backed user) into the dashboard.
  // Reuses an existing user with that Slack id or email; otherwise creates a plain user.
  async grantAccess(
    slackUserId: string,
    displayName: string,
    email: string | null
  ): Promise<{ user: User; created: boolean }> {
    const existing = await this.findBySlackIdentity(slackUserId, email);
    if (existing) return { user: existing, created: false };

    const sameName = await prisma.user.findMany({
      where: { slackUserId: null, displayName: { equals: displayName, mode: "insensitive" } },
    });
    if (sameName.length === 1) {
      const linked = await prisma.user.update({ where: { id: sameName[0]!.id }, data: { slackUserId } });
      return { user: linked, created: false };
    }

    const emailFree = email !== null && !(await this.isEmailTaken(email));

    try {
      const user = await prisma.user.create({
        data: { slackUserId, displayName, bitbucketEmail: emailFree ? email : null },
      });
      return { user, created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await prisma.user.findUnique({ where: { slackUserId } });
      if (!raced) throw error;
      return { user: raced, created: false };
    }
  }

  async getUserBySlackId(slackUserId: string): Promise<User | null> {
    return prisma.user.findUnique({
      where: { slackUserId },
    });
  }

  async getUserByGithubId(githubId: number): Promise<User | null> {
    return prisma.user.findUnique({
      where: { githubId },
    });
  }

  async tryAutoLinkByName(user: User): Promise<User> {
    if (!this.slackApp || user.slackUserId) {
      return user;
    }

    try {
      const slackUsers = await this.getSlackUsers();
      if (!slackUsers.length) {
        return user;
      }

      const linkedSlackIds = await this.getLinkedSlackUserIds();
      const availableSlackUsers = slackUsers.filter(
        (su) => !su.deleted && !su.is_bot && !linkedSlackIds.has(su.id)
      );

      const match = findBestMatch(
        user.displayName,
        availableSlackUsers,
        (su) => this.getSlackUserDisplayName(su),
        0.7
      );

      if (match) {
        console.log(
          `[AutoLink] Matched "${user.displayName}" to Slack user "${this.getSlackUserDisplayName(match.item)}" (score: ${match.score.toFixed(2)})`
        );

        return prisma.user.update({
          where: { id: user.id },
          data: { slackUserId: match.item.id },
        });
      }
    } catch (error) {
      console.error("[AutoLink] Failed to auto-link user:", error);
    }

    return user;
  }

  private getSlackUserDisplayName(member: SlackMember): string {
    return (
      member.profile?.real_name ||
      member.real_name ||
      member.profile?.display_name ||
      member.name
    );
  }

  async findSlackUserIdByHandle(handle: string): Promise<string | null> {
    const wanted = handle.replace(/^@/, "").trim().toLowerCase();
    if (!wanted) return null;

    const members = (await this.getSlackUsers()).filter((member) => !member.deleted && !member.is_bot);
    const names = (member: SlackMember) =>
      [member.name, member.profile?.display_name, member.profile?.real_name, member.real_name]
        .filter((name): name is string => Boolean(name))
        .map((name) => name.toLowerCase());

    const matches = members.filter((member) => names(member).includes(wanted));
    return matches.length === 1 ? matches[0]!.id : null;
  }

  async slackDisplayName(slackUserId: string): Promise<string | null> {
    const member = (await this.getSlackUsers()).find((candidate) => candidate.id === slackUserId);
    if (!member) return null;
    return member.profile?.real_name || member.real_name || member.profile?.display_name || member.name || null;
  }

  private async getSlackUsers(): Promise<SlackMember[]> {
    if (!this.slackApp) {
      return [];
    }

    const now = Date.now();
    if (
      this.slackUsersCache &&
      now - this.slackUsersCacheTime < UserService.CACHE_TTL_MS
    ) {
      return this.slackUsersCache;
    }

    try {
      const result = await this.slackApp.client.users.list({});
      const members = (result.members || []) as SlackMember[];

      this.slackUsersCache = members;
      this.slackUsersCacheTime = now;

      return members;
    } catch (error) {
      console.error("[AutoLink] Failed to fetch Slack users:", error);
      return this.slackUsersCache || [];
    }
  }

  private async getLinkedSlackUserIds(): Promise<Set<string>> {
    const linkedUsers = await prisma.user.findMany({
      where: { slackUserId: { not: null } },
      select: { slackUserId: true },
    });

    return new Set(linkedUsers.map((u) => u.slackUserId!));
  }
}

export const userService = new UserService();
