import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PriorQuote, RunState, RunSummary } from "../core/types";
import type { MemoryStore } from "../core/orchestrator";

export class FileRunStore implements MemoryStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  async save(state: RunState): Promise<void> {
    await this.init();
    const target = this.file(state.id);
    const temp = `${target}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(state), "utf8");
    await rename(temp, target);
  }

  async load(id: string): Promise<RunState | null> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const raw = await readFile(this.file(id), "utf8");
        return JSON.parse(raw) as RunState;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
    return null;
  }

  async recall(customerName: string): Promise<PriorQuote[]> {
    const rows = await this.list();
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
  }

  async remember(_quote: PriorQuote): Promise<void> {
    // Run files are the memory. recall() reads them back.
  }

  async list(sessionId?: string): Promise<RunSummary[]> {
    await this.init();
    const { readdir, unlink } = await import("node:fs/promises");
    const files = (await readdir(this.dir)).filter((name) => name.endsWith(".json"));
    const runs: RunSummary[] = [];
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const file of files) {
      const state = await this.load(file.replace(/\.json$/, ""));
      if (!state) continue;
      if (state.updatedAt < cutoff) {
        await unlink(this.file(state.id)).catch(() => undefined);
        continue;
      }
      if (sessionId && state.sessionId !== sessionId) continue;
      runs.push({
        id: state.id,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        status: state.status,
        customerName: state.intake?.customerName ?? null,
        totalGbp: state.costing?.totalGbp ?? null,
        providerLabel: state.providerLabel,
        approvalRequired: state.approval.required,
        sessionId: state.sessionId ?? "local",
      });
    }
    return runs.sort((a, b) => b.createdAt - a.createdAt);
  }
}
