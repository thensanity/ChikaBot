import { randomBytes } from "node:crypto";

const TTL_MS = 20 * 60 * 1000;

type Kind = "approve" | "deny";

type Entry = {
  sessionId: string;
  approvalId: string;
  exp: number;
  kind: Kind;
};

const tokens = new Map<string, Entry>();

function prune(): void {
  const now = Date.now();
  for (const [k, v] of tokens) {
    if (v.exp < now) {
      tokens.delete(k);
    }
  }
}

function invalidateApproval(sessionId: string, approvalId: string): void {
  for (const [k, v] of tokens) {
    if (v.sessionId === sessionId && v.approvalId === approvalId) {
      tokens.delete(k);
    }
  }
}

/** One-time Approve / Deny tokens for a single pending approval (Slack buttons, Discord components). */
export function mintApprovalPair(
  sessionId: string,
  approvalId: string
): { approveToken: string; denyToken: string } {
  prune();
  const exp = Date.now() + TTL_MS;
  const approveToken = randomBytes(18).toString("base64url");
  const denyToken = randomBytes(18).toString("base64url");
  tokens.set(approveToken, {
    sessionId,
    approvalId,
    exp,
    kind: "approve",
  });
  tokens.set(denyToken, {
    sessionId,
    approvalId,
    exp,
    kind: "deny",
  });
  return { approveToken, denyToken };
}

export function consumeApprovalToken(
  token: string,
  expectedKind: Kind
): { sessionId: string; approvalId: string; approved: boolean } | null {
  prune();
  const e = tokens.get(token);
  if (!e || e.exp < Date.now()) {
    tokens.delete(token);
    return null;
  }
  if (e.kind !== expectedKind) {
    return null;
  }
  invalidateApproval(e.sessionId, e.approvalId);
  return {
    sessionId: e.sessionId,
    approvalId: e.approvalId,
    approved: e.kind === "approve",
  };
}
