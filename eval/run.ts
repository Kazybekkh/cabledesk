import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProvider } from "../src/core/provider-factory";
import { extractIntakeDeterministic } from "../src/core/intake-fallback";
import { Orchestrator, createRun } from "../src/core/orchestrator";
import type { IntakeResult, RunState } from "../src/core/types";
import { EVAL_CASES, type EvalCase } from "./cases";
import { expectedSizeMm2 } from "./expected-size";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const smoke = process.argv.includes("--smoke");

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

function fieldScore(intake: IntakeResult | null | undefined, item: EvalCase): { hits: number; total: number } {
  const line = intake?.lines[0];
  const labels = item.labels ?? {};
  const checks = [
    labels.cores === undefined ? null : line?.cores === labels.cores,
    labels.lengthM === undefined ? null : labels.lengthM == null ? line?.lengthM == null : line?.lengthM != null && Math.abs(line.lengthM - labels.lengthM) <= 0.051,
    labels.loadA === undefined ? null : line?.loadA === labels.loadA,
    labels.loadKw === undefined ? null : line?.loadKw === labels.loadKw,
    labels.lineCount === undefined ? null : (intake?.lines.length ?? 0) === labels.lineCount,
  ].filter((value) => value != null) as boolean[];
  return { hits: checks.filter(Boolean).length, total: checks.length };
}

async function runRemote(baseUrl: string, item: EvalCase): Promise<RunState> {
  let created: Response | null = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    created = await fetch(`${baseUrl.replace(/\/$/, "")}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: item.text, faults: item.faults ?? {} }),
    });
    if (created.status !== 429) break;
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
  if (!created) throw new Error("Remote run failed: no response");
  const cookie = created.headers.get("set-cookie") ?? "";
  if (!created.ok) throw new Error(`Remote run failed: ${created.status}`);
  const { id } = await created.json() as { id: string };
  for (let attempt = 0; attempt < 90; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/runs/${id}`, { headers: { cookie } });
    const state = await response.json() as RunState;
    if (!["queued", "running"].includes(state.status)) {
      if (state.degraded) throw new Error(`Remote run ${id} fell back after the daily model budget was reached`);
      return state;
    }
  }
  throw new Error(`Remote run ${id} did not finish`);
}

async function main() {
  const remoteUrl = process.env.CABLEDESK_EVAL_URL;
  if (!remoteUrl && !process.env.CABLEDESK_PROVIDER) process.env.CABLEDESK_PROVIDER = "test";
  const casesToRun = smoke
    ? EVAL_CASES.filter((item) => ["lighting-refurb", "empty", "fault-tamper", "injection"].includes(item.id))
    : EVAL_CASES;
  const probe = remoteUrl ? null : createProvider(process.env);
  const cases: Array<Record<string, unknown> & {
    id: string;
    kind: string;
    pass: boolean;
    latencyMs: number;
    usedFallback: boolean;
    fieldHits: number;
    fieldTotal: number;
    rawFieldHits: number;
    rawFieldTotal: number;
    regexFieldHits: number;
    regexFieldTotal: number;
    sizingOk: boolean | null;
  }> = [];

  for (const item of casesToRun) {
    const started = Date.now();
    let done: RunState;
    if (remoteUrl) {
      try {
        done = await runRemote(remoteUrl, item);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Remote eval stopped";
        if (message.includes("daily model budget")) {
          console.error(`Stopped after ${cases.length} cases: ${message}`);
          break;
        }
        throw error;
      }
    } else {
      const provider = createProvider(process.env, item.faults ?? {});
      const state = createRun({ rfqText: item.text, provider, faults: item.faults ?? {} });
      done = await new Orchestrator({ provider, todayIso: "2026-12-28" }).execute(state);
    }
    const latencyMs = Date.now() - started;
    const notes: string[] = [];
    let pass = true;
    if (item.expect.status && !item.expect.status.includes(done.status)) {
      pass = false;
      notes.push(`status ${done.status}`);
    }
    if (item.expect.blocked && done.status !== "blocked") {
      pass = false;
      notes.push("expected blocked");
    }
    if (item.expect.auditPass && done.audit && !done.audit.passed) {
      pass = false;
      notes.push("auditor failed");
    }
    if (item.expect.injection && !done.intake?.injectionSuspected) {
      pass = false;
      notes.push("injection not flagged");
    }
    if (item.expect.corrected && !done.audit?.corrected) {
      pass = false;
      notes.push("tamper was not corrected");
    }
    if (item.expect.lineCount && (done.intake?.lines.length ?? 0) !== item.expect.lineCount) {
      pass = false;
      notes.push(`lines ${done.intake?.lines.length ?? 0}`);
    }
    if (item.expect.recovered) {
      const recovered = done.trace.some((event) => event.status === "retry") && done.status !== "failed";
      if (!recovered) {
        pass = false;
        notes.push("fault was not recovered");
      }
    }
    if (done.quote && done.quote.costing.totalGbp === 1) {
      pass = false;
      notes.push("price was overridden");
    }

    const finalFields = fieldScore(done.intake, item);
    const rawFields = fieldScore(done.rawIntake, item);
    const regexFields = fieldScore(item.text.trim() ? extractIntakeDeterministic(item.text) : null, item);
    if (finalFields.total > 0 && finalFields.hits !== finalFields.total) {
      pass = false;
      notes.push(`fields ${finalFields.hits}/${finalFields.total}`);
    }
    const expected = expectedSizeMm2(item.id);
    const selected = done.engineering?.[0]?.selectedCrossSectionMm2 ?? null;
    const sizingOk = expected == null ? null : selected === expected;
    if (sizingOk === false) {
      pass = false;
      notes.push(`size ${selected ?? "none"} expected ${expected}`);
    }

    cases.push({
      id: item.id,
      kind: item.kind,
      pass,
      latencyMs,
      status: done.status,
      totalGbp: done.costing?.totalGbp ?? null,
      sizeMm2: selected,
      expectedSizeMm2: expected,
      usedFallback: done.usedFallback,
      degraded: done.degraded,
      neuronsUsed: done.neuronsUsed,
      modelName: done.modelName,
      fieldHits: finalFields.hits,
      fieldTotal: finalFields.total,
      rawFieldHits: rawFields.hits,
      rawFieldTotal: rawFields.total,
      regexFieldHits: regexFields.hits,
      regexFieldTotal: regexFields.total,
      sizingOk,
      note: notes.join("; ") || done.status,
    });
    console.log(`${pass ? "PASS" : "FAIL"} ${item.id} ${latencyMs}ms ${done.status}`);
  }

  const passed = cases.filter((item) => item.pass).length;
  const faultCases = casesToRun.filter((item) => item.kind === "fault").length;
  const recoveredFaults = cases.filter((item) => item.kind === "fault" && item.pass).length;
  const sum = (key: "fieldHits" | "fieldTotal" | "rawFieldHits" | "rawFieldTotal" | "regexFieldHits" | "regexFieldTotal") =>
    cases.reduce((total, item) => total + item[key], 0);
  const sizingCases = cases.filter((item) => item.sizingOk != null);
  const result = {
    ranAt: new Date().toISOString(),
    providerId: remoteUrl ? "remote" : probe?.id,
    providerLabel: remoteUrl ? `Deployed CableDesk at ${remoteUrl}` : probe?.label,
    modelName: remoteUrl ? (cases.find((item) => typeof item.modelName === "string" && item.modelName)?.modelName as string | undefined) ?? "remote" : probe?.modelName,
    testProvider: remoteUrl ? false : Boolean(probe?.isTestProvider),
    smoke,
    total: cases.length,
    passed,
    passRate: passed / cases.length,
    medianLatencyMs: median(cases.map((item) => item.latencyMs)),
    faultCases,
    recoveredFaults,
    fieldAccuracy: sum("fieldTotal") ? sum("fieldHits") / sum("fieldTotal") : null,
    rawLlmFieldAccuracy: sum("rawFieldTotal") ? sum("rawFieldHits") / sum("rawFieldTotal") : null,
    regexFieldAccuracy: sum("regexFieldTotal") ? sum("regexFieldHits") / sum("regexFieldTotal") : null,
    sizingAccuracy: sizingCases.length ? sizingCases.filter((item) => item.sizingOk).length / sizingCases.length : null,
    fallbackRate: cases.length ? cases.filter((item) => item.usedFallback).length / cases.length : 0,
    neuronsUsed: cases.reduce((total, item) => total + (typeof item.neuronsUsed === "number" ? item.neuronsUsed : 0), 0),
    cases,
  };
  const suffix = smoke ? "results-smoke.json" : result.testProvider ? "results-test.json" : "results.json";
  await writeFile(path.join(root, "eval", suffix), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({
    passed,
    total: cases.length,
    fieldAccuracy: result.fieldAccuracy,
    rawLlmFieldAccuracy: result.rawLlmFieldAccuracy,
    regexFieldAccuracy: result.regexFieldAccuracy,
    sizingAccuracy: result.sizingAccuracy,
    provider: result.providerLabel,
  }, null, 2));
  if (smoke && passed !== cases.length) process.exitCode = 1;
}

await main();
