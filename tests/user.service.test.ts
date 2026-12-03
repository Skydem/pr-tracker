import { describe, it, expect, vi, beforeEach } from "vitest";
import { prisma } from "../src/db/client.js";
import { UserService } from "../src/services/user.service.js";
import { githubApiService } from "../src/services/github-api.service.js";

describe("UserService", () => {
  let userService: UserService;

  beforeEach(() => {
    userService = new UserService();
    vi.clearAllMocks();
  });

  const baseUser = {
    bitbucketUuid: null,
    bitbucketEmail: null,
    githubId: null,
    githubLogin: null,
    slackUserId: null,
    notificationsMuted: false,
    isWatcher: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  describe("findOrCreateGithubUser", () => {
    it("returns the user already known by GitHub id", async () => {
      const known = { ...baseUser, id: "user-1", githubId: 101, githubLogin: "jdev", slackUserId: "S1", displayName: "John" };
      vi.mocked(prisma.user.findUnique).mockResolvedValue(known as never);

      const result = await userService.findOrCreateGithubUser({ id: 101, login: "jdev" });

      expect(result).toEqual(known);
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it("follows a renamed GitHub login", async () => {
      const known = { ...baseUser, id: "user-1", githubId: 101, githubLogin: "old", slackUserId: "S1", displayName: "John" };
      vi.mocked(prisma.user.findUnique).mockResolvedValue(known as never);
      vi.mocked(prisma.user.update).mockResolvedValue({ ...known, githubLogin: "new" } as never);

      await userService.findOrCreateGithubUser({ id: 101, login: "new" });

      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: "user-1" }, data: { githubLogin: "new" } });
    });

    it("binds the id to a user an admin pre-linked by login", async () => {
      const preLinked = { ...baseUser, id: "user-2", githubLogin: "Sarah-R", slackUserId: "S2", displayName: "Sarah" };
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(preLinked as never);
      vi.mocked(prisma.user.update).mockResolvedValue({ ...preLinked, githubId: 202 } as never);

      await userService.findOrCreateGithubUser({ id: 202, login: "sarah-r" });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: "user-2" },
        data: { githubId: 202, githubLogin: "sarah-r" },
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it("attaches a new GitHub account to the existing Bitbucket-era user with the same name", async () => {
      const legacy = { ...baseUser, id: "user-3", bitbucketUuid: "{bb}", slackUserId: "S3", isWatcher: true, displayName: "Kamil Grabowski" };
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.user.findMany).mockResolvedValue([legacy] as never);
      vi.mocked(githubApiService.hasCredentials).mockReturnValue(true);
      vi.mocked(githubApiService.getUserProfile).mockResolvedValue({
        id: 303,
        login: "kgrab",
        name: "Kamil Grabowski",
        email: null,
      });
      vi.mocked(prisma.user.update).mockResolvedValue({ ...legacy, githubId: 303, githubLogin: "kgrab" } as never);

      const result = await userService.findOrCreateGithubUser({ id: 303, login: "kgrab" });

      expect(result.id).toBe("user-3");
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: "user-3" },
        data: { githubId: 303, githubLogin: "kgrab" },
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it("creates a user named after the GitHub profile when nobody matches", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.user.findMany).mockResolvedValue([]);
      vi.mocked(githubApiService.hasCredentials).mockReturnValue(true);
      vi.mocked(githubApiService.getUserProfile).mockResolvedValue({
        id: 404,
        login: "newbie",
        name: "New Person",
        email: "new@example.com",
      });
      vi.mocked(prisma.user.create).mockResolvedValue({ ...baseUser, id: "user-4", displayName: "New Person" } as never);

      await userService.findOrCreateGithubUser({ id: 404, login: "newbie" });

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: { githubId: 404, githubLogin: "newbie", bitbucketEmail: "new@example.com", displayName: "New Person" },
      });
    });

    it("falls back to the login as the name without API credentials", async () => {
      vi.mocked(githubApiService.hasCredentials).mockReturnValue(false);
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.user.findMany).mockResolvedValue([]);
      vi.mocked(prisma.user.create).mockResolvedValue({ ...baseUser, id: "user-5", displayName: "ghost" } as never);

      await userService.findOrCreateGithubUser({ id: 505, login: "ghost" });

      expect(githubApiService.getUserProfile).not.toHaveBeenCalled();
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: { githubId: 505, githubLogin: "ghost", bitbucketEmail: null, displayName: "ghost" },
      });
    });

    it("returns the row a concurrent webhook created first", async () => {
      const winner = { ...baseUser, id: "user-6", githubId: 606, displayName: "racer" };
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.user.findMany).mockResolvedValue([]);
      vi.mocked(prisma.user.create).mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
      vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(winner as never);

      const result = await userService.findOrCreateGithubUser({ id: 606, login: "racer" });

      expect(result).toEqual(winner);
    });
  });

  describe("findSlackUserIdByHandle", () => {
    const members = [
      { id: "U1", name: "marek.miernik", profile: { display_name: "Marek", real_name: "Marek Miernik" } },
      { id: "U2", name: "kamil", profile: { display_name: "Kamil G", real_name: "Kamil Grabowski" } },
      { id: "U3", name: "old", profile: { display_name: "Marek" }, deleted: true },
      { id: "U4", name: "bot", profile: { display_name: "kamil-bot" }, is_bot: true },
    ];

    beforeEach(() => {
      userService.setSlackApp({ client: { users: { list: vi.fn().mockResolvedValue({ members }) } } } as never);
    });

    it("matches a plain @handle against username, display name and real name", async () => {
      expect(await userService.findSlackUserIdByHandle("@marek.miernik")).toBe("U1");
      expect(await userService.findSlackUserIdByHandle("@Marek")).toBe("U1");
      expect(await userService.findSlackUserIdByHandle("@kamil g")).toBe("U2");
    });

    it("returns null when nobody or more than one person matches", async () => {
      expect(await userService.findSlackUserIdByHandle("@nobody")).toBeNull();
    });
  });

  describe("rememberEmail", () => {
    it("ignores GitHub noreply addresses", async () => {
      await userService.rememberEmail(101, "101+jdev@users.noreply.github.com");

      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it("stores a commit email on a user who has none", async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...baseUser, id: "user-1", githubId: 101, slackUserId: "S1", displayName: "John" } as never);
      vi.mocked(prisma.user.findFirst).mockResolvedValue(null);

      await userService.rememberEmail(101, "John@Example.com");

      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: "user-1" }, data: { bitbucketEmail: "john@example.com" } });
    });
  });

  describe("getUserBySlackId", () => {
    it("should return user by slack id", async () => {
      const user = {
        id: "user-1",
        bitbucketUuid: "bb-uuid-1",
        bitbucketEmail: "test@example.com",
        slackUserId: "slack-1",
        displayName: "Test User",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.mocked(prisma.user.findUnique).mockResolvedValue(user);

      const result = await userService.getUserBySlackId("slack-1");

      expect(result).toEqual(user);
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { slackUserId: "slack-1" },
      });
    });
  });
});
