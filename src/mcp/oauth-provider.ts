import { createHash, randomBytes } from "node:crypto";
import type { Response } from "express";
import type { Prisma } from "@prisma/client";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  InvalidGrantError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { prisma } from "../db/client.js";
import { decodeSignedToken, encodeSignedToken } from "../auth/signed-token.js";

export const MCP_SCOPE = "prs";
export const CONSENT_PATH = "/mcp-auth/consent";

const PENDING_TYPE = "mcp-authorization";
const PENDING_TTL_SECONDS = 10 * 60;
const CODE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const ROTATION_GRACE_MS = 60 * 1000;
const LAST_USED_RESOLUTION_MS = 60 * 1000;

export interface PendingAuthorization {
  typ: typeof PENDING_TYPE;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string | null;
  exp: number;
}

export interface McpOAuthProviderOptions {
  resourceUrl: string;
  secret: string;
  now?: () => Date;
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function normalizeResource(value: string | URL | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  const hash = text.indexOf("#");
  return (hash === -1 ? text : text.slice(0, hash)).replace(/\/+$/, "");
}

export class McpOAuthProvider implements OAuthServerProvider {
  private readonly resourceUrl: string;
  private readonly secret: string;
  private readonly now: () => Date;

  constructor(options: McpOAuthProviderOptions) {
    this.resourceUrl = normalizeResource(options.resourceUrl)!;
    this.secret = options.secret;
    this.now = options.now ?? (() => new Date());
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId: string) => {
        const row = await prisma.oAuthClient.findUnique({ where: { clientId } });
        return row ? (row.info as unknown as OAuthClientInformationFull) : undefined;
      },
      registerClient: async (client) => {
        const full = client as OAuthClientInformationFull;
        await prisma.oAuthClient.create({
          data: {
            clientId: full.client_id,
            clientName: full.client_name ?? null,
            redirectUris: full.redirect_uris.map(String),
            info: full as unknown as Prisma.InputJsonValue,
          },
        });
        return full;
      },
    };
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    const pending: PendingAuthorization = {
      typ: PENDING_TYPE,
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state ?? null,
      resource: normalizeResource(params.resource),
      exp: Math.floor(this.now().getTime() / 1000) + PENDING_TTL_SECONDS,
    };

    res.redirect(302, `${CONSENT_PATH}?req=${encodeURIComponent(this.encodePending(pending))}`);
  }

  encodePending(pending: PendingAuthorization): string {
    return encodeSignedToken(pending, this.secret);
  }

  decodePending(raw: unknown): PendingAuthorization | null {
    if (typeof raw !== "string" || raw === "") return null;

    const pending = decodeSignedToken<PendingAuthorization>(raw, this.secret);

    if (
      pending === null ||
      pending.typ !== PENDING_TYPE ||
      typeof pending.clientId !== "string" ||
      typeof pending.redirectUri !== "string" ||
      typeof pending.codeChallenge !== "string" ||
      typeof pending.exp !== "number" ||
      pending.exp < this.now().getTime() / 1000
    ) {
      return null;
    }

    return pending;
  }

  async issueAuthorizationCode(pending: PendingAuthorization, userId: string): Promise<string> {
    const code = randomSecret();

    await prisma.oAuthCode.create({
      data: {
        codeHash: hashSecret(code),
        clientId: pending.clientId,
        userId,
        redirectUri: pending.redirectUri,
        codeChallenge: pending.codeChallenge,
        scopes: [MCP_SCOPE],
        resource: pending.resource,
        expiresAt: new Date(this.now().getTime() + CODE_TTL_MS),
      },
    });

    return code;
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const row = await prisma.oAuthCode.findUnique({
      where: { codeHash: hashSecret(authorizationCode) },
    });

    if (!row || row.clientId !== client.client_id) {
      throw new InvalidGrantError("Invalid authorization code");
    }

    return row.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const now = this.now();
    const codeHash = hashSecret(authorizationCode);

    const claimed = await prisma.oAuthCode.updateMany({
      where: { codeHash, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });

    if (claimed.count !== 1) {
      throw new InvalidGrantError("Authorization code is invalid, expired or already used");
    }

    const row = await prisma.oAuthCode.findUnique({ where: { codeHash } });

    if (!row || row.clientId !== client.client_id) {
      throw new InvalidGrantError("Authorization code was issued to another client");
    }

    if (redirectUri !== undefined && redirectUri !== row.redirectUri) {
      throw new InvalidGrantError("redirect_uri does not match the authorization request");
    }

    const requested = normalizeResource(resource);
    if (requested !== null && row.resource !== null && requested !== row.resource) {
      throw new InvalidGrantError("resource does not match the authorization request");
    }

    return this.issueTokens({
      clientId: row.clientId,
      userId: row.userId,
      scopes: row.scopes,
      resource: row.resource ?? requested,
    });
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    _scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const now = this.now();
    const row = await prisma.oAuthToken.findUnique({
      where: { refreshHash: hashSecret(refreshToken) },
    });

    if (
      !row ||
      row.clientId !== client.client_id ||
      row.revokedAt !== null ||
      row.refreshExpiresAt <= now ||
      (row.rotatedAt !== null && now.getTime() - row.rotatedAt.getTime() > ROTATION_GRACE_MS)
    ) {
      throw new InvalidGrantError("Refresh token is invalid or expired");
    }

    const requested = normalizeResource(resource);
    if (requested !== null && row.resource !== null && requested !== row.resource) {
      throw new InvalidGrantError("resource does not match the original grant");
    }

    if (row.rotatedAt === null) {
      await prisma.oAuthToken.update({ where: { id: row.id }, data: { rotatedAt: now } });
    }

    return this.issueTokens({
      clientId: row.clientId,
      userId: row.userId,
      scopes: row.scopes,
      resource: row.resource ?? requested,
    });
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const now = this.now();
    const row = await prisma.oAuthToken.findUnique({ where: { accessHash: hashSecret(token) } });

    if (!row || row.revokedAt !== null || row.accessExpiresAt <= now) {
      throw new InvalidTokenError("Access token is invalid or expired");
    }

    if (row.resource !== null && row.resource !== this.resourceUrl) {
      throw new InvalidTokenError("Token was not issued for this resource");
    }

    if (row.lastUsedAt === null || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      void prisma.oAuthToken
        .update({ where: { id: row.id }, data: { lastUsedAt: now } })
        .catch((error: unknown) => console.error("[MCP] Failed to record token use:", error));
    }

    return {
      token,
      clientId: row.clientId,
      scopes: row.scopes,
      expiresAt: Math.floor(row.accessExpiresAt.getTime() / 1000),
      resource: new URL(this.resourceUrl),
      extra: { userId: row.userId },
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest
  ): Promise<void> {
    const hash = hashSecret(request.token);

    await prisma.oAuthToken.updateMany({
      where: {
        clientId: client.client_id,
        revokedAt: null,
        OR: [{ accessHash: hash }, { refreshHash: hash }],
      },
      data: { revokedAt: this.now() },
    });
  }

  private async issueTokens(grant: {
    clientId: string;
    userId: string;
    scopes: string[];
    resource: string | null;
  }): Promise<OAuthTokens> {
    const now = this.now().getTime();
    const accessToken = randomSecret();
    const refreshToken = randomSecret();

    await prisma.oAuthToken.create({
      data: {
        accessHash: hashSecret(accessToken),
        refreshHash: hashSecret(refreshToken),
        clientId: grant.clientId,
        userId: grant.userId,
        scopes: grant.scopes,
        resource: grant.resource,
        accessExpiresAt: new Date(now + ACCESS_TTL_MS),
        refreshExpiresAt: new Date(now + REFRESH_TTL_MS),
      },
    });

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: refreshToken,
      scope: grant.scopes.join(" "),
    };
  }
}
