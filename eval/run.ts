import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProvider } from "../src/core/provider-factory";
import { Orchestrator, createRun } from "../src/core/orchestrator";
import { EVAL_CASES } from "./cases";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

async function main() {
  if (!process.env.CABLEDESK_PROVIDER) process.env.CABLEDESK_PROVIDER = "test";
  const probe = createProvider(process.env);
  const cases = [];
  for (const item of EVAL_CASES) {
    const provider = createProvider(process.env, item.faults ?? {});
    const started = Date.now();
    const state = createRun({ rfqText: item.text, provider, faults: item.faults ?? {} });
    const orchestrator = new Orchestrator({ provider, todayIso: "2026-12-28" });
    const done = await orchestrator.execute(state);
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
    if (item.expect.auditPass && !done.audit?.passed) {
      pass = false;
      notes.push("auditor failed");
    }
    if (item.expect.injection && !done.intake?.injectionSuspected) {
      pass = false;
      notes.push("injection not flagged");
    }
    if (item.expect.minSizeMm2 && (done.engineering?.[0]?.selectedCrossSectionMm2 ?? 0) < item.expect.minSizeMm2) {
      pass = false;
      notes.push(`size ${done.engineering?.[0]?.selectedCrossSectionMm2 ?? "none"}`);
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
    const line = done.intake?.lines[0];
    const labels = item.labels ?? {};
    const fieldChecks = [
      labels.cores === undefined ? null : line?.cores === labels.cores,
      labels.lengthM === undefined ? null : line?.lengthM === labels.lengthM,
      labels.loadA === undefined ? null : line?.loadA === labels.loadA,
      labels.loadKw === undefined ? null : line?.loadKw === labels.loadKw,
      labels.lineCount === undefined ? null : (done.intake?.lines.length ?? 0) === labels.lineCount,
    ].filter((value) => value != null) as boolean[];
    const sizingOk = labels.sizeMm2 == null ? null : done.engineering?.[0]?.selectedCrossSectionMm2 === labels.sizeMm2
      || (done.engineering?.[0]?.requestedCrossSectionMm2 === labels.sizeMm2 && (done.engineering?.[0]?.selectedCrossSectionMm2 ?? 0) >= labels.sizeMm2);
    cases.push({
      id: item.id,
      kind: item.kind,
      pass,
      latencyMs,
      status: done.status,
      totalGbp: done.costing?.totalGbp ?? null,
      sizeMm2: done.engineering?.[0]?.selectedCrossSectionMm2 ?? null,
      usedFallback: done.usedFallback,
      fieldHits: fieldChecks.filter(Boolean).length,
      fieldTotal: fieldChecks.length,
      sizingOk,
      note: notes.join("; ") || done.status,
    });
    console.log(`${pass ? "PASS" : "FAIL"} ${item.id} ${latencyMs}ms ${done.status}`);
  }

  const passed = cases.filter((item) => item.pass).length;
  const faultCases = EVAL_CASES.filter((item) => item.kind === "fault").length;
  const recoveredFaults = cases.filter((item) => item.kind === "fault" && item.pass).length;
  const fieldHits = cases.reduce((sum, item) => sum + item.fieldHits, 0);
  const fieldTotal = cases.reduce((sum, item) => sum + item.fieldTotal, 0);
  const sizingCases = cases.filter((item) => item.sizingOk != null);
  const result = {
    ranAt: new Date().toISOString(),
    providerId: probe.id,
    providerLabel: probe.label,
    modelName: probe.modelName,
    testProvider: probe.isTestProvider,
    total: cases.length,
    passed,
    passRate: passed / cases.length,
    medianLatencyMs: median(cases.map((item) => item.latencyMs)),
    faultCases,
    recoveredFaults,
    fieldAccuracy: fieldTotal ? fieldHits / fieldTotal : null,
    sizingAccuracy: sizingCases.length ? sizingCases.filter((item) => item.sizingOk).length / sizingCases.length : null,
    fallbackRate: cases.filter((item) => item.usedFallback).length / cases.length,
    cases,
  };
  const suffix = probe.isTestProvider ? "results-test.json" : "results.json";
  await writeFile(path.join(root, "eval", suffix), JSON.stringify(result, null, 2));
  if (!probe.isTestProvider) {
    await writeFile(path.join(root, "eval/results.json"), JSON.stringify(result, null, 2));
  } else {
    await writeFile(path.join(root, "eval/results-test.json"), JSON.stringify(result, null, 2));
  }
  console.log(JSON.stringify({ passed, total: cases.length, provider: probe.label, model: probe.modelName }, null, 2));
  if (passed !== cases.length) process.exitCode = 1;
}

await main();
