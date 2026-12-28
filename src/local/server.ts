import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFallbackProvider, createProvider } from "../core/provider-factory";
import { RateLimiter } from "../core/guardrails";
import { DAILY_NEURON_LIMIT, DAILY_RUN_LIMIT, newSessionId, parseDecisionBody, parseRunBody, readSessionId, sessionCookie } from "../core/request";
import { Orchestrator, createRun } from "../core/orchestrator";
import { SAMPLE_RFQS } from "../core/samples";
import { STANDARDS_NOTE } from "../core/standards";
import type { DemoFaults, RunState } from "../core/types";
import { FileRunStore } from "./store";

if (!process.env.CABLEDESK_PROVIDER) process.env.CABLEDESK_PROVIDER = "llama";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const publicDir = path.join(root, "public");
const port = Number(process.env.PORT ?? 8787);
const store = new FileRunStore(process.env.CABLEDESK_DATA_DIR ?? path.join(root, "data"));
const limiter = new RateLimiter(30, 10 * 60 * 1000);
let daily = { day: "", count: 0, neurons: 0 };

function hasDailyBudget(): boolean {
  const day = new Date().toISOString().slice(0, 10);
  if (daily.day !== day) daily = { day, count: 0, neurons: 0 };
  return daily.count < DAILY_RUN_LIMIT && daily.neurons < DAILY_NEURON_LIMIT;
}

function sessionFrom(req: IncomingMessage, res: ServerResponse): string {
  const existing = readSessionId(req.headers.cookie ?? null);
  if (existing) return existing;
  const created = newSessionId();
  res.setHeader("set-cookie", sessionCookie(created));
  return created;
}
const listeners = new Map<string, Set<ServerResponse>>();

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 20_000) throw new Error("Request body too large");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function clientKey(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? "local";
}

function notify(state: RunState): void {
  const set = listeners.get(state.id);
  if (!set) return;
  const payload = `data: ${JSON.stringify({ id: state.id, status: state.status, traceLength: state.trace.length })}\n\n`;
  for (const res of set) res.write(payload);
}

async function startRun(text: string, faults: DemoFaults, sessionId: string, degraded: boolean): Promise<RunState> {
  const provider = createProvider(degraded ? { ...process.env, CABLEDESK_PROVIDER: "test" } : process.env, faults);
  const fallback = createFallbackProvider(process.env);
  const state = createRun({ rfqText: text, provider, faults, sessionId, degraded });
  await store.save(state);
  const orchestrator = new Orchestrator({
    provider,
    fallbackProvider: degraded ? undefined : fallback,
    memory: {
      recall: async (customerName) => {
        const rows = await store.list(sessionId);
        return rows
          .filter((row) => row.customerName?.toLowerCase() === customerName.toLowerCase())
          .slice(0, 5)
          .map((row) => ({
            runId: row.id,
            customerName: row.customerName ?? customerName,
            totalGbp: row.totalGbp,
            status: row.status,
            createdAt: row.createdAt,
          }));
      },
      remember: async () => {},
    },
    onUpdate: async (next) => {
      await store.save(next);
      notify(next);
    },
  });
  void orchestrator.execute(state).then(async (done) => {
    if (!done.degraded) daily.neurons += done.neuronsUsed;
    await store.save(done);
    notify(done);
  });
  return state;
}

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const sessionId = url.pathname.startsWith("/api/") ? sessionFrom(req, res) : "local";
    if (url.pathname === "/api/health") {
      const provider = createProvider(process.env);
      return send(res, 200, {
        ok: true,
        providerId: provider.id,
        providerLabel: provider.label,
        modelName: provider.modelName,
        testProvider: provider.isTestProvider,
        standardsNote: STANDARDS_NOTE,
      });
    }
    if (url.pathname === "/api/samples" && req.method === "GET") return send(res, 200, SAMPLE_RFQS);
    if (url.pathname === "/api/runs" && req.method === "GET") return send(res, 200, await store.list(sessionId));
    if (url.pathname === "/api/runs" && req.method === "POST") {
      if (!limiter.allow(clientKey(req))) return send(res, 429, { error: "Rate limit exceeded. Try again later." });
      let parsed;
      try {
        parsed = parseRunBody(JSON.parse((await readBody(req)) || "{}"));
      } catch (error) {
        return send(res, 400, { error: error instanceof Error ? error.message : "Invalid request body." });
      }
      const degraded = !hasDailyBudget();
      if (!degraded) daily.count += 1;
      const state = await startRun(parsed.text, parsed.faults, sessionId, degraded);
      return send(res, 202, { id: state.id, status: state.status, degraded });
    }
    const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (runMatch && req.method === "GET") {
      const state = await store.load(runMatch[1] ?? "");
      if (!state || state.sessionId !== sessionId) return send(res, 404, { error: "Run not found" });
      return send(res, 200, state);
    }
    const eventMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/events$/);
    if (eventMatch && req.method === "GET") {
      const id = eventMatch[1] ?? "";
      const owned = await store.load(id);
      if (!owned || owned.sessionId !== sessionId) return send(res, 404, { error: "Run not found" });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      const set = listeners.get(id) ?? new Set<ServerResponse>();
      set.add(res);
      listeners.set(id, set);
      req.on("close", () => set.delete(res));
      return;
    }
    const approveMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/decision$/);
    if (approveMatch && req.method === "POST") {
      const state = await store.load(approveMatch[1] ?? "");
      if (!state || state.sessionId !== sessionId) return send(res, 404, { error: "Run not found" });
      if (state.status !== "awaiting_approval") return send(res, 409, { error: "Run is not waiting for approval." });
      let body;
      try {
        body = parseDecisionBody(JSON.parse((await readBody(req)) || "{}"));
      } catch (error) {
        return send(res, 400, { error: error instanceof Error ? error.message : "Invalid decision." });
      }
      state.approval.decision = body.decision;
      state.approval.note = body.note;
      state.approval.decidedAt = Date.now();
      state.status = body.decision;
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
      await store.save(state);
      notify(state);
      return send(res, 200, state);
    }
    if (url.pathname === "/api/eval" && req.method === "GET") {
      try {
        const raw = await readFile(path.join(root, "eval/results.json"), "utf8");
        return send(res, 200, JSON.parse(raw));
      } catch {
        return send(res, 404, { error: "No evaluation results yet. Run npm run eval." });
      }
    }

    let filePath = url.pathname === "/" ? "/index.html" : url.pathname;
    const resolved = path.normalize(path.join(publicDir, filePath));
    if (!resolved.startsWith(publicDir)) return send(res, 403, "Forbidden");
    try {
      const data = await readFile(resolved);
      res.writeHead(200, { "content-type": mime[path.extname(resolved)] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      const index = await readFile(path.join(publicDir, "index.html"));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(index);
    }
  } catch (error) {
    send(res, 500, { error: error instanceof Error ? error.message : "Server error" });
  }
});

await store.init();
server.listen(port, "0.0.0.0", () => {
  console.log(`CableDesk local desk listening on http://127.0.0.1:${port}`);
});
