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
    expect(state.trace.some((event) => event.name === "catalog_lookup.error")).toBe(true);
    expect(state.trace.some((event) => event.name === "catalog_lookup.ok")).toBe(true);
  });

  it("recovers from malformed model output", async () => {
    const state = await runSample("lighting-refurb", { malformedModelOnce: true });
    expect(state.intake?.lines[0]?.cores).toBe(3);
    expect(["approved", "awaiting_approval"]).toContain(state.status);
    expect(state.trace.some((event) => event.status === "retry")).toBe(true);
  });

  it("recovers from an injected rate limit", async () => {
    const state = await runSample("lighting-refurb", { rateLimitOnce: true });
    expect(state.audit?.passed).toBe(true);
    expect(state.trace.some((event) => String(event.detail.error ?? "").includes("rate limit"))).toBe(true);
  });
});
