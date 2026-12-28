import { DurableObject } from "cloudflare:workers";
import { createFallbackProvider, createProvider } from "../core/provider-factory";
import { Orchestrator, createRun } from "../core/orchestrator";
import type { DemoFaults, RunState, RunSummary } from "../core/types";

export class RunObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS state (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
    `);
  }

  async start(id: string, text: string, faults: DemoFaults, sessionId: string, degraded: boolean): Promise<RunSummary> {
    const existing = await this.read();
    if (existing) return this.summary(existing);
    const provider = createProvider(
      {
        CABLEDESK_PROVIDER: degraded ? "test" : "workers-ai",
        WORKERS_AI_MODEL: this.env.WORKERS_AI_MODEL,
        WORKERS_AI_FALLBACK_MODEL: this.env.WORKERS_AI_FALLBACK_MODEL,
      },
      faults,
      degraded ? undefined : this.env.AI,
    );
    const state = createRun({ rfqText: text, provider, faults, sessionId, degraded });
    state.id = id;
    await this.write(state);
    await this.ctx.storage.setAlarm(Date.now() + 10);
    return this.summary(state);
  }

  async alarm(): Promise<void> {
    const state = await this.read();
    if (!state || state.status !== "queued") return;
    const provider = createProvider(
      {
        CABLEDESK_PROVIDER: state.degraded ? "test" : "workers-ai",
        WORKERS_AI_MODEL: this.env.WORKERS_AI_MODEL,
        WORKERS_AI_FALLBACK_MODEL: this.env.WORKERS_AI_FALLBACK_MODEL,
      },
      state.faults,
      state.degraded ? undefined : this.env.AI,
    );
    const fallback = state.degraded ? undefined : createFallbackProvider(
      {
        CABLEDESK_PROVIDER: "workers-ai",
        WORKERS_AI_FALLBACK_MODEL: this.env.WORKERS_AI_FALLBACK_MODEL,
      },
      this.env.AI,
    );
    const orchestrator = new Orchestrator({
      provider,
      fallbackProvider: fallback,
      memory: {
        recall: (customerName) => this.env.DESK.getByName("desk").recall(state.sessionId, customerName),
        remember: async () => {},
      },
      onUpdate: async (next) => {
        await this.write(next);
        await this.env.DESK.getByName("desk").remember(this.summary(next));
      },
    });
    try {
      const done = await orchestrator.execute(state);
      await this.write(done);
      await this.env.DESK.getByName("desk").remember(this.summary(done));
      if (!done.degraded) await this.env.DESK.getByName("desk").settleNeurons(done.neuronsUsed);
    } catch (error) {
      if (!state.degraded) await this.env.DESK.getByName("desk").settleNeurons(state.neuronsUsed);
      throw error;
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const state = await this.read();
    if (!state) return Response.json({ error: "Run not found" }, { status: 404 });
    if (url.pathname.endsWith("/events")) {
      return new Response(`data: ${JSON.stringify({ id: state.id, status: state.status, traceLength: state.trace.length })}\n\n`, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      });
    }
    if (url.pathname.endsWith("/decision") && request.method === "POST") {
      if (state.status !== "awaiting_approval") {
        return Response.json({ error: "Run is not waiting for approval." }, { status: 409 });
      }
      let body;
      try {
        const { parseDecisionBody } = await import("../core/request");
        body = parseDecisionBody(await request.json());
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : "Invalid decision." }, { status: 400 });
      }
      state.approval.decision = body.decision;
      state.approval.note = body.note ?? null;
      state.approval.decidedAt = Date.now();
      state.status = body.decision;
      state.updatedAt = Date.now();
      state.trace.push({
        id: `evt_${crypto.randomUUID()}`,
        seq: state.trace.length + 1,
        at: Date.now(),
        kind: "approval",
        agent: "human",
        name: body.decision === "approved" ? "Human approved the quote" : "Human rejected the quote",
        status: "ok",
        detail: { note: state.approval.note },
      });
      await this.write(state);
      return Response.json(state);
    }
    return Response.json(state);
  }

  private async read(): Promise<RunState | null> {
    const row = this.ctx.storage.sql.exec<{ json: string }>("SELECT json FROM state LIMIT 1").toArray()[0];
    return row ? (JSON.parse(row.json) as RunState) : null;
  }

  private async write(state: RunState): Promise<void> {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO state (id, json) VALUES (?, ?)", state.id, JSON.stringify(state));
  }

  private summary(state: RunState): RunSummary {
    return {
      id: state.id,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      status: state.status,
      customerName: state.intake?.customerName ?? null,
      totalGbp: state.costing?.totalGbp ?? null,
      providerLabel: state.providerLabel,
      approvalRequired: state.approval.required,
      sessionId: state.sessionId,
    };
  }
}
