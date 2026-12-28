import { MAX_RFQ_CHARS } from "./guardrails";
import type { DemoFaults } from "./types";

export const SESSION_COOKIE = "cabledesk_session";
export const RUN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DAILY_RUN_LIMIT = 120;
export const DAILY_NEURON_LIMIT = 7000;
/** Held against the daily neuron cap while a model-backed run is in flight. */
export const NEURON_RESERVATION = 1500;

export function newSessionId(): string {
  return `ses_${crypto.randomUUID()}`;
}

export function readSessionId(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(/(?:^|;\s*)cabledesk_session=([^;]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export function sessionCookie(sessionId: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`;
}

export function parseRunBody(raw: unknown): { text: string; faults: DemoFaults } {
  if (!raw || typeof raw !== "object") throw new Error("Request body must be a JSON object.");
  const body = raw as { text?: unknown; faults?: unknown };
  if (typeof body.text !== "string") throw new Error("text must be a string.");
  if (body.text.length > MAX_RFQ_CHARS) throw new Error(`RFQ exceeds ${MAX_RFQ_CHARS} characters.`);
  const faultsIn = body.faults && typeof body.faults === "object" ? body.faults as Record<string, unknown> : {};
  const faults: DemoFaults = {
    toolFailureOnce: faultsIn.toolFailureOnce === true,
    malformedModelOnce: faultsIn.malformedModelOnce === true,
    rateLimitOnce: faultsIn.rateLimitOnce === true,
    tamperTotalOnce: faultsIn.tamperTotalOnce === true,
  };
  return { text: body.text, faults };
}

export function parseDecisionBody(raw: unknown): { decision: "approved" | "rejected"; note: string | null } {
  if (!raw || typeof raw !== "object") throw new Error("Request body must be a JSON object.");
  const body = raw as { decision?: unknown; note?: unknown };
  if (body.decision !== "approved" && body.decision !== "rejected") {
    throw new Error("decision must be approved or rejected");
  }
  if (body.note != null && typeof body.note !== "string") throw new Error("note must be a string.");
  const note = typeof body.note === "string" ? body.note.slice(0, 400) : null;
  return { decision: body.decision, note };
}
