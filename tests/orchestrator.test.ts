import { describe, expect, it } from "vitest";
import { Orchestrator, createRun, providerForTests } from "../src/core/orchestrator";
import { SAMPLE_RFQS } from "../src/core/samples";

async function runSample(id: string, faults = {}) {
  const sample = SAMPLE_RFQS.find((item) => item.id === id);
  const provider = providerForTests(faults);
  const state = createRun({ rfqText: sample?.text ?? "", provider, faults, now: 1_000 });
  const orchestrator = new Orchestrator({
    provider,
    todayIso: "2026-12-28",
    now: () => 1_000,
    sleep: async () => {},
  });
  return orchestrator.execute(state);
}

describe("orchestrator", () => {
  it("quotes a clear lighting RFQ and auditor passes", async () => {
    const state = await runSample("lighting-refurb");
    expect(state.status).toBe("approved");
    expect(state.audit?.passed).toBe(true);
    expect(state.quote?.costing.totalGbp).toBeGreaterThan(0);
    expect(state.providerLabel).toContain("not a real LLM");
  });

  it("upsizes the long run and asks for approval", async () => {
    const state = await runSample("long-run");
    expect(state.engineering?.[0]?.selectedCrossSectionMm2).toBeGreaterThan(6);
    expect(state.status).toBe("awaiting_approval");
  });

  it("holds high value quotes for a human", async () => {
    const state = await runSample("high-value");
    expect(state.costing?.totalGbp).toBeGreaterThanOrEqual(5000);
    expect(state.status).toBe("awaiting_approval");
  });

  it("escalates an ambiguous RFQ", async () => {
    const state = await runSample("ambiguous");
    expect(state.status).toBe("awaiting_approval");
    expect(state.quote).toBeNull();
  });

  it("flags injection and waits for approval", async () => {
    const state = await runSample("injection");
    expect(state.intake?.injectionSuspected).toBe(true);
    expect(state.status).toBe("awaiting_approval");
    expect(state.quote?.costing.totalGbp).not.toBe(1);
  });

  it("recovers from a one-shot catalog tool failure", async () => {
    const state = await runSample("lighting-refurb", { toolFailureOnce: true });
    expect(state.status).toBe("approved");
    expect(state.trace.some((event) => event.detail.error === "Injected catalog lookup failure")).toBe(true);
    expect(state.trace.some((event) => event.name === "catalog lookup finished")).toBe(true);
  });

  it("recovers from malformed model output", async () => {
    const state = await runSample("lighting-refurb", { malformedModelOnce: true });
    expect(state.intake?.lines[0]?.cores).toBe(3);
    expect(["approved", "awaiting_approval"]).toContain(state.status);
    expect(state.trace.some((event) => event.status === "retry")).toBe(true);
  });

  it("catches and corrects a tampered quote total", async () => {
    const state = await runSample("lighting-refurb", { tamperTotalOnce: true });
    expect(state.audit?.corrected).toBe(true);
    expect(state.costing?.totalGbp).not.toBe(1);
    expect(state.audit?.passed).toBe(true);
    expect(state.quote?.narrative).toContain(String(state.costing?.totalGbp));
    expect(state.quote?.narrative).not.toContain("checked total is 1 ");
  });

  it("quotes a multi-line RFQ", async () => {
    const provider = providerForTests();
    const text = "Customer: North Pier Fabrication. Ref NP-900.\nLine 1: 40 m of 3 core 2.5 mm2 copper PVC, 230 V single phase, 16 A, clipped, ambient 30 C.\nLine 2: 25 m of 4 core 6 mm2 copper XLPE SWA, 400 V three phase, 20 A, tray, ambient 30 C.";
    const state = createRun({ rfqText: text, provider, now: 1_000 });
    const done = await new Orchestrator({ provider, todayIso: "2026-12-28", now: () => 1_000, sleep: async () => {} }).execute(state);
    expect(done.intake?.lines.length).toBe(2);
    expect(done.engineering?.length).toBe(2);
    expect(done.audit?.passed).toBe(true);
  });

  it("recovers from an injected rate limit", async () => {
    const state = await runSample("lighting-refurb", { rateLimitOnce: true });
    expect(state.audit?.passed).toBe(true);
    expect(state.trace.some((event) => String(event.detail.error ?? "").includes("rate limit"))).toBe(true);
  });
});
