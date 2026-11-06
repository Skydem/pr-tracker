import type { Request, Response, Router } from "express";
import { Router as createRouter } from "express";
import { dashboardService } from "../services/dashboard.service.js";
import { prService } from "../services/pr.service.js";
import { notificationService } from "../services/notification.service.js";
import { isAdminSlackUser } from "../utils/admin.js";
import { aiReviewService, type AiReviewRequestFailure } from "../services/ai-review.service.js";
import { hurryService, type HurryFailure } from "../services/hurry.service.js";
import { requireViewer } from "../auth/session.js";
import { commitService, type RequestCommitReviewResult } from "../services/commit.service.js";
import {
  describeLinkFailure,
  markAllPendingReviewed,
  markLinkReviewed,
} from "../services/commit-review.flow.js";
import { clampLimit } from "../utils/activity.js";
import {
  renderBoard,
  renderPersonBoard,
  renderActivity,
  renderNotFound,
} from "./dashboard.view.js";

const PERSON_ACTIVITY_PREVIEW_LIMIT = 10;

export function createDashboardRouter(): Router {
  const router = createRouter();

  router.get("/", async (req: Request, res: Response) => {
    const viewer = req.viewer ?? null;

    try {
      const personId = typeof req.query.person === "string" ? req.query.person : null;

      const board = await dashboardService.getBoard();

      if (personId === null) {
        res.type("html").send(renderBoard(board, viewer));
        return;
      }

      const person = await dashboardService.getPersonBoard(
        personId,
        board.generatedAt,
        board
      );

      if (person === null) {
        res.status(404).type("html").send(renderNotFound("That person is not in the tracker.", viewer));
        return;
      }

      const activity = await dashboardService.getActivity({
        limit: PERSON_ACTIVITY_PREVIEW_LIMIT,
        personId,
      });

      res.type("html").send(renderPersonBoard(person, board, activity, viewer));
    } catch (error) {
      console.error("[Dashboard] Failed to render:", error);
      res.status(500).type("html").send(renderNotFound("The dashboard could not be loaded.", viewer));
    }
  });

  router.get("/activity", async (req: Request, res: Response) => {
    const viewer = req.viewer ?? null;

    try {
      const personId = typeof req.query.person === "string" ? req.query.person : null;
      const limit = clampLimit(req.query.limit);

      const board = await dashboardService.getBoard();

      const person = personId !== null ? await dashboardService.getPersonRef(personId) : null;

      if (personId !== null && person === null) {
        res.status(404).type("html").send(renderNotFound("That person is not in the tracker.", viewer));
        return;
      }

      const activity = await dashboardService.getActivity({
        limit,
        personId: personId ?? undefined,
      });

      res.type("html").send(renderActivity(activity, board, person, viewer));
    } catch (error) {
      console.error("[Dashboard] Failed to render activity:", error);
      res.status(500).type("html").send(renderNotFound("The dashboard could not be loaded.", viewer));
    }
  });

  router.post("/pr/:prId/request-re-review", requireViewer, async (req: Request, res: Response) => {
    const viewer = req.viewer;

    if (!viewer || viewer.userId === null) {
      res.status(401).json({ error: "Sign in with Slack to do that" });
      return;
    }

    const body = req.body as { reviewerIds?: unknown };
    const reviewerIds = Array.isArray(body.reviewerIds)
      ? body.reviewerIds.filter((id): id is string => typeof id === "string")
      : [];

    const result = await prService.requestReReview(req.params.prId!, viewer.userId, reviewerIds);

    if (!result.ok) {
      res.status(reReviewErrorStatus(result.reason)).json({ error: reReviewErrorMessage(result.reason) });
      return;
    }

    const updatedPR = await prService.getPRWithReviewers(req.params.prId!).catch(() => null);
    if (updatedPR) {
      await notificationService.notifyReviewersOnReReviewRequested(
        updatedPR,
        result.requestedIds,
        viewer.displayName
      );
    }

    res.json({ ok: true, requested: result.requestedIds.length });
  });

  router.post("/pr/:prId/request-commit-review", requireViewer, async (req: Request, res: Response) => {
    const viewer = req.viewer;

    if (!viewer || viewer.userId === null) {
      res.status(401).json({ error: "Sign in with Slack to do that" });
      return;
    }

    const body = req.body as { reviewerIds?: unknown; fromHash?: unknown };
    const reviewerIds = Array.isArray(body.reviewerIds)
      ? body.reviewerIds.filter((id): id is string => typeof id === "string")
      : [];
    const fromHash = typeof body.fromHash === "string" ? body.fromHash : "";

    const result = await commitService.requestReview(req.params.prId!, viewer.userId, reviewerIds, fromHash);

    if (!result.ok) {
      res.status(commitReviewErrorStatus(result.reason)).json({ error: commitReviewErrorMessage(result.reason) });
      return;
    }

    const updatedPR = await prService.getPRWithReviewers(req.params.prId!).catch(() => null);
    if (updatedPR) {
      await notificationService.notifyReviewersOnCommitReviewRequested(
        updatedPR,
        result.requestedIds,
        viewer.displayName,
        result.commits.map((commit) => ({ hash: commit.hash, message: commit.message })),
        result.link
      );
    }

    res.json({ ok: true, requested: result.requestedIds.length, commits: result.commits.length, link: result.link });
  });

  router.post("/pr/:prId/mark-re-reviewed", requireViewer, async (req: Request, res: Response) => {
    const viewer = req.viewer;

    if (!viewer || viewer.userId === null) {
      res.status(401).json({ error: "Sign in with Slack to do that" });
      return;
    }

    const result = await markAllPendingReviewed(req.params.prId!, {
      userId: viewer.userId,
      displayName: viewer.displayName,
    });

    if (!result.ok) {
      res.status(reReviewedErrorStatus(result.reason)).json({ error: reReviewedErrorMessage(result.reason) });
      return;
    }

    res.json({ ok: true, reviewedCommits: result.reviewedCommits, remaining: result.remaining });
  });

  router.post("/mark-reviewed-by-link", requireViewer, async (req: Request, res: Response) => {
    const viewer = req.viewer;

    if (!viewer || viewer.userId === null) {
      res.status(401).json({ error: "Sign in with Slack to do that" });
      return;
    }

    const body = req.body as { link?: unknown; pullRequestId?: unknown };
    const link = typeof body.link === "string" ? body.link : "";
    const pullRequestId = typeof body.pullRequestId === "string" ? body.pullRequestId : undefined;

    const result = await markLinkReviewed(
      { userId: viewer.userId, displayName: viewer.displayName },
      link,
      pullRequestId
    );

    if (result.ok) {
      res.json({
        ok: true,
        bitbucketId: result.pullRequest.bitbucketId,
        title: result.pullRequest.title,
        reviewed: result.reviewed,
        remaining: result.remaining,
      });
      return;
    }

    if (result.reason === "AMBIGUOUS") {
      res.status(409).json({ error: describeLinkFailure(result), candidates: result.candidates });
      return;
    }

    res.status(linkErrorStatus(result.reason)).json({ error: describeLinkFailure(result) });
  });

  router.post("/pr/:prId/request-ai-review", requireViewer, async (req: Request, res: Response) => {
    const viewer = req.viewer;

    if (!viewer || viewer.userId === null) {
      res.status(401).json({ error: "Sign in with Slack to do that" });
      return;
    }

    const result = await aiReviewService.request(req.params.prId!, viewer.userId, {
      asAdmin: isAdminSlackUser(viewer.slackUserId),
    });

    if (!result.ok) {
      res.status(aiReviewErrorStatus(result.reason)).json({ error: aiReviewErrorMessage(result.reason) });
      return;
    }

    res.status(202).json({ ok: true, reviewId: result.reviewId });
  });

  router.post("/pr/:prId/hurry", requireViewer, async (req: Request, res: Response) => {
    const viewer = req.viewer;

    if (!viewer || viewer.userId === null) {
      res.status(401).json({ error: "Sign in with Slack to do that" });
      return;
    }

    const result = await hurryService.hurry(req.params.prId!, viewer.userId);

    if (!result.ok) {
      res.status(hurryErrorStatus(result.reason)).json({ error: hurryErrorMessage(result.reason) });
      return;
    }

    const updatedPR = await prService.getPRWithReviewers(req.params.prId!).catch(() => null);
    if (updatedPR) {
      await notificationService.notifyOnHurry(
        updatedPR,
        result.target,
        result.targetIds,
        viewer.displayName,
        result.count
      );
    }

    res.json({ ok: true, count: result.count });
  });

  return router;
}

function hurryErrorStatus(reason: HurryFailure): number {
  switch (reason) {
    case "NOT_FOUND":
      return 404;
    case "IS_TARGET":
      return 403;
    case "NOT_HURRYABLE":
      return 409;
    case "COOLING_DOWN":
      return 429;
  }
}

function hurryErrorMessage(reason: HurryFailure): string {
  switch (reason) {
    case "NOT_FOUND":
      return "Pull request not found";
    case "IS_TARGET":
      return "You cannot hurry yourself";
    case "NOT_HURRYABLE":
      return "This pull request has not been waiting long enough to hurry";
    case "COOLING_DOWN":
      return "You already hurried this one recently";
  }
}

function aiReviewErrorStatus(reason: AiReviewRequestFailure): number {
  switch (reason) {
    case "NOT_CONFIGURED":
      return 503;
    case "NOT_FOUND":
      return 404;
    case "NOT_AUTHOR":
      return 403;
    case "ALREADY_REVIEWED":
    case "IN_PROGRESS":
      return 409;
  }
}

function aiReviewErrorMessage(reason: AiReviewRequestFailure): string {
  switch (reason) {
    case "NOT_CONFIGURED":
      return "AI review is not configured on this server";
    case "NOT_FOUND":
      return "Pull request not found";
    case "NOT_AUTHOR":
      return "Only the author or an admin can request an AI review";
    case "ALREADY_REVIEWED":
      return "This pull request already has its AI review";
    case "IN_PROGRESS":
      return "An AI review is already running for this pull request";
  }
}

function reReviewErrorStatus(reason: "NOT_FOUND" | "NOT_AUTHOR" | "NO_REVIEWERS_SELECTED"): number {
  switch (reason) {
    case "NOT_FOUND":
      return 404;
    case "NOT_AUTHOR":
      return 403;
    case "NO_REVIEWERS_SELECTED":
      return 400;
  }
}

function reReviewErrorMessage(reason: "NOT_FOUND" | "NOT_AUTHOR" | "NO_REVIEWERS_SELECTED"): string {
  switch (reason) {
    case "NOT_FOUND":
      return "Pull request not found";
    case "NOT_AUTHOR":
      return "Only the author can request a re-review";
    case "NO_REVIEWERS_SELECTED":
      return "Select at least one reviewer";
  }
}

function reReviewedErrorStatus(reason: "NOT_FOUND" | "NOT_REVIEWER" | "NOT_AWAITING_RE_REVIEW"): number {
  switch (reason) {
    case "NOT_FOUND":
      return 404;
    case "NOT_REVIEWER":
      return 403;
    case "NOT_AWAITING_RE_REVIEW":
      return 400;
  }
}

function reReviewedErrorMessage(reason: "NOT_FOUND" | "NOT_REVIEWER" | "NOT_AWAITING_RE_REVIEW"): string {
  switch (reason) {
    case "NOT_FOUND":
      return "Pull request not found";
    case "NOT_REVIEWER":
      return "Only a reviewer on this PR can do that";
    case "NOT_AWAITING_RE_REVIEW":
      return "No re-review was requested from you";
  }
}

function commitReviewErrorStatus(reason: Exclude<RequestCommitReviewResult, { ok: true }>["reason"]): number {
  switch (reason) {
    case "NOT_FOUND":
      return 404;
    case "NOT_AUTHOR":
      return 403;
    case "NO_REVIEWERS_SELECTED":
    case "COMMIT_NOT_FOUND":
      return 400;
  }
}

function commitReviewErrorMessage(reason: Exclude<RequestCommitReviewResult, { ok: true }>["reason"]): string {
  switch (reason) {
    case "NOT_FOUND":
      return "Pull request not found";
    case "NOT_AUTHOR":
      return "Only the author can request a review of commits";
    case "NO_REVIEWERS_SELECTED":
      return "Select at least one reviewer";
    case "COMMIT_NOT_FOUND":
      return "That commit is no longer part of the pull request. Reload and pick again.";
  }
}

function linkErrorStatus(reason: string): number {
  switch (reason) {
    case "INVALID_LINK":
    case "NOTHING_TO_MARK":
      return 400;
    case "NOT_REVIEWER":
      return 403;
    default:
      return 404;
  }
}
