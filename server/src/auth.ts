import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { appendAudit } from "./audit.js";
import { getStore, patchStore } from "./data/store.js";

const SCRYPT_KEYLEN = 64;
const PAIR_HASH_LEN = 32;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_TTL_SEC = Math.floor(SESSION_TTL_MS / 1000);

const sessions = new Map<string, number>();

type PairEntry = { blob: Buffer; exp: number };
const pairings = new Map<string, PairEntry>();

function pruneSessions(): void {
  const now = Date.now();
  for (const [k, v] of sessions) {
    if (v <= now) sessions.delete(k);
  }
}

function prunePairings(): void {
  const now = Date.now();
  for (const [k, v] of pairings) {
    if (v.exp <= now) pairings.delete(k);
  }
}

export function hashGatewaySecret(plain: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(plain, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export function verifyGatewaySecret(plain: string, stored: string): boolean {
  if (!stored.startsWith("scrypt$")) {
    return false;
  }
  const parts = stored.split("$");
  if (parts.length !== 3) {
    return false;
  }
  const salt = Buffer.from(parts[1], "hex");
  const key = Buffer.from(parts[2], "hex");
  const key2 = scryptSync(plain, salt, SCRYPT_KEYLEN);
  if (key.length !== key2.length) {
    return false;
  }
  return timingSafeEqual(key, key2);
}

export function isAuthEnabled(): boolean {
  return Boolean(getStore().gatewaySecretHash?.trim());
}

/** One-time: copy CHIKABOT_GATEWAY_SECRET into hashed store so the env var is optional later. */
export function migrateEnvGatewaySecret(): void {
  const env = process.env.CHIKABOT_GATEWAY_SECRET?.trim();
  if (!env) {
    return;
  }
  const st = getStore();
  if (st.gatewaySecretHash?.trim()) {
    return;
  }
  patchStore({ gatewaySecretHash: hashGatewaySecret(env) });
  console.log(
    "[ChikaBot] Migrated CHIKABOT_GATEWAY_SECRET into state (you may unset the env var)"
  );
}

export function createSession(): string {
  pruneSessions();
  const token = randomBytes(32).toString("base64url");
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return token;
}

export function validateSession(token: string | undefined): boolean {
  if (!token?.trim()) {
    return false;
  }
  pruneSessions();
  const exp = sessions.get(token);
  return typeof exp === "number" && exp > Date.now();
}

export function revokeAllSessions(): void {
  sessions.clear();
}

export function extractBearer(req: Request): string | undefined {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) {
    return undefined;
  }
  return h.slice(7).trim() || undefined;
}

export function createPairingChallenge(): { pairId: string; code: string } {
  prunePairings();
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const pairId = randomBytes(12).toString("base64url");
  const salt = randomBytes(8);
  const h = scryptSync(code, salt, PAIR_HASH_LEN);
  pairings.set(pairId, {
    blob: Buffer.concat([salt, h]),
    exp: Date.now() + 5 * 60 * 1000,
  });
  return { pairId, code };
}

export function consumePairingCode(pairId: string, code: string): boolean {
  prunePairings();
  const p = pairings.get(pairId);
  if (!p || p.exp < Date.now()) {
    pairings.delete(pairId);
    return false;
  }
  const salt = p.blob.subarray(0, 8);
  const want = p.blob.subarray(8);
  const got = scryptSync(code, salt, PAIR_HASH_LEN);
  pairings.delete(pairId);
  if (want.length !== got.length) {
    return false;
  }
  return timingSafeEqual(want, got);
}

function isHookPath(path: string): boolean {
  return path.startsWith("/api/hooks/inbound/");
}

function isSlackEventsPath(path: string): boolean {
  return path.startsWith("/api/slack");
}

/** Inbound webhooks from chat platforms (no gateway Bearer). */
function isOpenChannelIngressPath(path: string): boolean {
  return (
    path.startsWith("/api/channels/universal/") ||
    path.startsWith("/api/channels/mattermost/") ||
    path === "/api/channels/line" ||
    path.startsWith("/api/channels/line/")
  );
}

export function gatewayAuthMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!isAuthEnabled()) {
    next();
    return;
  }
  const path = req.path || req.url?.split("?")[0] || "";
  if (isHookPath(path)) {
    next();
    return;
  }
  if (isSlackEventsPath(path)) {
    next();
    return;
  }
  if (isOpenChannelIngressPath(path)) {
    next();
    return;
  }

  const token = extractBearer(req);
  if (validateSession(token)) {
    next();
    return;
  }

  const raw = req.headers["x-chikabot-gateway-secret"];
  const gw = typeof raw === "string" ? raw : undefined;
  const hash = getStore().gatewaySecretHash;
  if (gw && hash && verifyGatewaySecret(gw, hash)) {
    next();
    return;
  }

  res.status(401).json({
    error: "Unauthorized",
    authRequired: true,
  });
}
