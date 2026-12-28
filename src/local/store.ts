import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RunState, RunSummary } from "../core/types";

export class FileRunStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  async save(state: RunState): Promise<void> {
    await this.init();
    await writeFile(this.file(state.id), JSON.stringify(state), "utf8");
  }

  async load(id: string): Promise<RunState | null> {
    try {
      const raw = await readFile(this.file(id), "utf8");
      return JSON.parse(raw) as RunState;
    } catch {
      return null;
    }
  }

  async list(): Promise<RunSummary[]> {
    await this.init();
    const { readdir } = await import("node:fs/promises");
    const files = (await readdir(this.dir)).filter((name) => name.endsWith(".json"));
    const runs: RunSummary[] = [];
    for (const file of files) {
      const state = await this.load(file.replace(/\.json$/, ""));
      if (!state) continue;
      runs.push({
        id: state.id,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        status: state.status,
        customerName: state.intake?.customerName ?? null,
        totalGbp: state.costing?.totalGbp ?? null,
        providerLabel: state.providerLabel,
        approvalRequired: state.approval.required,
      });
    }
    return runs.sort((a, b) => b.createdAt - a.createdAt);
  }
}
