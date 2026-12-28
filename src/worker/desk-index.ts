import { DurableObject } from "cloudflare:workers";
import evalResults from "../../eval/results.json";
import { SAMPLE_RFQS } from "../core/samples";
import { STANDARDS_NOTE } from "../core/standards";
import {
  DAILY_NEURON_LIMIT,
  DAILY_RUN_LIMIT,
  NEURON_RESERVATION,
  RUN_TTL_MS,
  newSessionId,
  parseRunBody,
  readSessionId,
  sessionCookie,
} from "../core/request";
import type { PriorQuote, RunSummary } from "../core/types";

interface RateRow extends Record<string, SqlStorageValue> {
  key: string;
  hits: string;
}

export class DeskIndex extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        status TEXT NOT NULL,
        customer_name TEXT,
        total_gbp REAL,
        provider_label TEXT NOT NULL,
        approval_required INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rates (
        key TEXT PRIMARY KEY,
        hits TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS budget (
        day TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        neurons INTEGER NOT NULL DEFAULT 0
      );
    `);
    try {
      this.ctx.storage.sql.exec("ALTER TABLE budget ADD COLUMN neurons INTEGER NOT NULL DEFAULT 0");
    } catch {
      // The column already exists on a fresh table.
    }
  }

  async fetch(request: Request): Promise<Response> {
    this.expire();
    const url = new URL(request.url);
    const session = this.session(request);
    const respond = (body: unknown, status = 200) => {
      const response = Response.json(body, { status });
      response.headers.append("set-cookie", sessionCookie(session.id));
      return response;
    };

    if (url.pathname === "/api/health") {
      return respond({
        ok: true,
        providerId: "workers-ai",
        providerLabel: "Cloudflare Workers AI",
        modelName: this.env.WORKERS_AI_MODEL,
        testProvider: false,
        standardsNote: STANDARDS_NOTE,
      });
    }
    if (url.pathname === "/api/samples") return respond(SAMPLE_RFQS);
    if (url.pathname === "/api/eval") return respond(evalResults);
    if (url.pathname === "/api/runs" && request.method === "GET") {
      const rows = this.ctx.storage.sql.exec<{
        id: string;
        session_id: string;
        created_at: number;
        updated_at: number;
        status: RunSummary["status"];
        customer_name: string | null;
        total_gbp: number | null;
        provider_label: string;
        approval_required: number;
      }>(
        "SELECT id, session_id, created_at, updated_at, status, customer_name, total_gbp, provider_label, approval_required FROM runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 50",
        session.id,
      ).toArray();
      return respond(rows.map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        status: row.status,
        customerName: row.customer_name,
        totalGbp: row.total_gbp,
        providerLabel: row.provider_label,
        approvalRequired: Boolean(row.approval_required),
        sessionId: row.session_id,
      })));
    }
    if (url.pathname === "/api/runs" && request.method === "POST") {
      const ip = request.headers.get("cf-connecting-ip") ?? "local";
      if (!this.allow(ip)) return respond({ error: "Rate limit exceeded. Try again later." }, 429);
      let parsed;
      try {
        parsed = parseRunBody(await request.json());
      } catch (error) {
        return respond({ error: error instanceof Error ? error.message : "Invalid request body." }, 400);
      }
      const degraded = !this.hasNeuronBudget();
      if (!degraded) this.reserveRun();
      const id = `run_${crypto.randomUUID()}`;
      const stub = this.env.RUNS.getByName(id);
      try {
        const created = await stub.start(id, parsed.text, parsed.faults, session.id, degraded);
        this.upsert(created);
        return respond({ id, status: created.status, degraded }, 202);
      } catch (error) {
        if (!degraded) await this.settleNeurons(0);
        throw error;
      }
    }

    const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)(?:\/(events|decision))?$/);
    if (runMatch) {
      const id = runMatch[1] ?? "";
      if (!this.owns(id, session.id)) return respond({ error: "Run not found" }, 404);
      const stub = this.env.RUNS.getByName(id);
      const response = await stub.fetch(request);
      const headers = new Headers(response.headers);
      headers.append("set-cookie", sessionCookie(session.id));
      if (runMatch[2] === "decision" && response.ok) {
        const state = (await response.clone().json()) as {
          id: string;
          sessionId: string;
          createdAt: number;
          updatedAt: number;
          status: RunSummary["status"];
          intake: { customerName: string | null } | null;
          costing: { totalGbp: number } | null;
          providerLabel: string;
          approval: { required: boolean };
        };
        this.upsert({
          id: state.id,
          sessionId: state.sessionId,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
          status: state.status,
          customerName: state.intake?.customerName ?? null,
          totalGbp: state.costing?.totalGbp ?? null,
          providerLabel: state.providerLabel,
          approvalRequired: state.approval.required,
        });
      }
      return new Response(response.body, { status: response.status, headers });
    }

    return respond({ error: "Not found" }, 404);
  }

  async remember(summary: RunSummary): Promise<void> {
    this.upsert(summary);
  }

  async recall(sessionId: string, customerName: string): Promise<PriorQuote[]> {
    const rows = this.ctx.storage.sql.exec<{
      id: string;
      customer_name: string | null;
      total_gbp: number | null;
      status: PriorQuote["status"];
      created_at: number;
    }>(
      "SELECT id, customer_name, total_gbp, status, created_at FROM runs WHERE session_id = ? AND lower(customer_name) = lower(?) ORDER BY created_at DESC LIMIT 5",
      sessionId,
      customerName,
    ).toArray();
    return rows.map((row) => ({
      runId: row.id,
      customerName: row.customer_name ?? customerName,
      totalGbp: row.total_gbp,
      status: row.status,
      createdAt: row.created_at,
    }));
  }

  private session(request: Request): { id: string } {
    return { id: readSessionId(request.headers.get("cookie")) ?? newSessionId() };
  }

  private owns(id: string, sessionId: string): boolean {
    const row = this.ctx.storage.sql.exec<{ session_id: string }>("SELECT session_id FROM runs WHERE id = ?", id).toArray()[0];
    return row?.session_id === sessionId;
  }

  private upsert(summary: RunSummary): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO runs (id, session_id, created_at, updated_at, status, customer_name, total_gbp, provider_label, approval_required)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         updated_at = excluded.updated_at,
         status = excluded.status,
         customer_name = excluded.customer_name,
         total_gbp = excluded.total_gbp,
         provider_label = excluded.provider_label,
         approval_required = excluded.approval_required`,
      summary.id,
      summary.sessionId,
      summary.createdAt,
      summary.updatedAt,
      summary.status,
      summary.customerName,
      summary.totalGbp,
      summary.providerLabel,
      summary.approvalRequired ? 1 : 0,
    );
  }

  private allow(key: string): boolean {
    const now = Date.now();
    const row = this.ctx.storage.sql.exec<RateRow>("SELECT key, hits FROM rates WHERE key = ?", key).toArray()[0];
    const hits = (row ? (JSON.parse(row.hits) as number[]) : []).filter((ts) => now - ts < 10 * 60 * 1000);
    if (hits.length >= 30) {
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO rates (key, hits, updated_at) VALUES (?, ?, ?)", key, JSON.stringify(hits), now);
      return false;
    }
    hits.push(now);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO rates (key, hits, updated_at) VALUES (?, ?, ?)", key, JSON.stringify(hits), now);
    return true;
  }

  async settleNeurons(actual: number): Promise<void> {
    const day = new Date().toISOString().slice(0, 10);
    const row = this.ctx.storage.sql.exec<{ count: number; neurons: number }>("SELECT count, neurons FROM budget WHERE day = ?", day).toArray()[0];
    const next = Math.max(0, (row?.neurons ?? 0) - NEURON_RESERVATION + Math.max(0, actual));
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO budget (day, count, neurons) VALUES (?, ?, ?)",
      day,
      row?.count ?? 0,
      next,
    );
  }

  private reserveRun(): void {
    const day = new Date().toISOString().slice(0, 10);
    const row = this.ctx.storage.sql.exec<{ count: number; neurons: number }>("SELECT count, neurons FROM budget WHERE day = ?", day).toArray()[0];
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO budget (day, count, neurons) VALUES (?, ?, ?)",
      day,
      (row?.count ?? 0) + 1,
      (row?.neurons ?? 0) + NEURON_RESERVATION,
    );
  }

  private hasNeuronBudget(): boolean {
    const day = new Date().toISOString().slice(0, 10);
    const row = this.ctx.storage.sql.exec<{ count: number; neurons: number }>("SELECT count, neurons FROM budget WHERE day = ?", day).toArray()[0];
    if ((row?.count ?? 0) >= DAILY_RUN_LIMIT) return false;
    return (row?.neurons ?? 0) < DAILY_NEURON_LIMIT;
  }

  private expire(): void {
    const cutoff = Date.now() - RUN_TTL_MS;
    this.ctx.storage.sql.exec("DELETE FROM runs WHERE updated_at < ?", cutoff);
    this.ctx.storage.sql.exec("DELETE FROM rates WHERE updated_at < ?", Date.now() - 10 * 60 * 1000);
    const day = new Date().toISOString().slice(0, 10);
    this.ctx.storage.sql.exec("DELETE FROM budget WHERE day < ?", day);
  }
}
