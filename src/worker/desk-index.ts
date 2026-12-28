import { DurableObject } from "cloudflare:workers";
import { MAX_RFQ_CHARS } from "../core/guardrails";
import { SAMPLE_RFQS } from "../core/samples";
import { STANDARDS_NOTE } from "../core/standards";
import type { DemoFaults, RunSummary } from "../core/types";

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
        hits TEXT NOT NULL
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      return Response.json({
        ok: true,
        providerId: "workers-ai",
        providerLabel: "Cloudflare Workers AI",
        modelName: this.env.WORKERS_AI_MODEL,
        testProvider: false,
        standardsNote: STANDARDS_NOTE,
      });
    }
    if (url.pathname === "/api/samples") return Response.json(SAMPLE_RFQS);
    if (url.pathname === "/api/eval") {
      return Response.json({
        error: "Evaluation results are produced by the local harness and committed under eval/results.json.",
      }, { status: 404 });
    }
    if (url.pathname === "/api/runs" && request.method === "GET") {
      const rows = this.ctx.storage.sql.exec<{
        id: string;
        created_at: number;
        updated_at: number;
        status: RunSummary["status"];
        customer_name: string | null;
        total_gbp: number | null;
        provider_label: string;
        approval_required: number;
      }>(
        "SELECT id, created_at, updated_at, status, customer_name, total_gbp, provider_label, approval_required FROM runs ORDER BY created_at DESC LIMIT 50",
      ).toArray();
      return Response.json(rows.map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        status: row.status,
        customerName: row.customer_name,
        totalGbp: row.total_gbp,
        providerLabel: row.provider_label,
        approvalRequired: Boolean(row.approval_required),
      })));
    }
    if (url.pathname === "/api/runs" && request.method === "POST") {
      const ip = request.headers.get("cf-connecting-ip") ?? "local";
      if (!this.allow(ip)) return Response.json({ error: "Rate limit exceeded. Try again later." }, { status: 429 });
      const body = (await request.json()) as { text?: string; faults?: DemoFaults };
      const text = body.text ?? "";
      if (text.length > MAX_RFQ_CHARS) {
        return Response.json({ error: `RFQ exceeds ${MAX_RFQ_CHARS} characters.` }, { status: 400 });
      }
      const id = `run_${crypto.randomUUID()}`;
      const stub = this.env.RUNS.getByName(id);
      const created = await stub.start(id, text, body.faults ?? {});
      this.upsert(created);
      return Response.json({ id, status: created.status }, { status: 202 });
    }

    const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)(?:\/(events|decision))?$/);
    if (runMatch) {
      const id = runMatch[1] ?? "";
      const stub = this.env.RUNS.getByName(id);
      const response = await stub.fetch(request);
      if (runMatch[2] === "decision" && response.ok) {
        const state = (await response.clone().json()) as {
          id: string;
          createdAt: number;
          updatedAt: number;
          status: string;
          intake: { customerName: string | null } | null;
          costing: { totalGbp: number } | null;
          providerLabel: string;
          approval: { required: boolean };
        };
        this.upsert({
          id: state.id,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
          status: state.status as RunSummary["status"],
          customerName: state.intake?.customerName ?? null,
          totalGbp: state.costing?.totalGbp ?? null,
          providerLabel: state.providerLabel,
          approvalRequired: state.approval.required,
        });
      }
      return response;
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }

  async remember(summary: RunSummary): Promise<void> {
    this.upsert(summary);
  }

  private upsert(summary: RunSummary): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO runs (id, created_at, updated_at, status, customer_name, total_gbp, provider_label, approval_required)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         updated_at = excluded.updated_at,
         status = excluded.status,
         customer_name = excluded.customer_name,
         total_gbp = excluded.total_gbp,
         provider_label = excluded.provider_label,
         approval_required = excluded.approval_required`,
      summary.id,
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
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO rates (key, hits) VALUES (?, ?)", key, JSON.stringify(hits));
      return false;
    }
    hits.push(now);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO rates (key, hits) VALUES (?, ?)", key, JSON.stringify(hits));
    return true;
  }
}
