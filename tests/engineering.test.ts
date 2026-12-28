import { describe, expect, it } from "vitest";
import { engineerLine, designCurrentA, voltDropV, resistanceOhmPerKm } from "../src/core/tools/engineering";
import { costEngineering } from "../src/core/tools/costing";
import { scheduleProduction } from "../src/core/tools/scheduling";
import { auditQuote } from "../src/core/tools/audit";
import type { RfqLine } from "../src/core/types";

const lighting: RfqLine = {
  description: "lighting",
  cores: 3,
  crossSectionMm2: 2.5,
  statedLength: 180,
  lengthUnit: "m",
  lengthM: 180,
  voltageV: 230,
  phases: 1,
  loadKw: null,
  loadA: 16,
  powerFactor: null,
  conductor: "copper",
  insulation: "PVC",
  armoured: false,
  installation: "clipped",
  ambientC: 30,
  maxVoltDropPct: 5,
};

describe("engineering tools", () => {
  it("computes single phase design current from amperes", () => {
    expect(designCurrentA(lighting, 230, 1)).toBe(16);
  });

  it("computes three phase current from kW", () => {
    const current = designCurrentA({ ...lighting, loadA: null, loadKw: 15, powerFactor: 0.86 }, 400, 3);
    expect(current).toBeGreaterThan(25);
    expect(current).toBeLessThan(26);
  });

  it("sizes a lighting circuit with deterministic ampacity and voltage drop", () => {
    const line = engineerLine({ lineIndex: 0, line: lighting });
    expect(line.selectedCrossSectionMm2).toBeGreaterThanOrEqual(2.5);
    expect(line.ampacityA).toBeGreaterThanOrEqual(16);
    expect(line.voltDropPct).toBeLessThanOrEqual(5);
    expect(line.sku).toContain("HV-CU-PVC-3C");
  });

  it("upsizes a long run when the requested size fails voltage drop", () => {
    const line = engineerLine({
      lineIndex: 0,
      line: {
        ...lighting,
        cores: 4,
        crossSectionMm2: 6,
        lengthM: 240,
        voltageV: 400,
        phases: 3,
        loadA: 28,
        insulation: "XLPE",
        armoured: true,
        maxVoltDropPct: 3,
      },
    });
    expect(line.selectedCrossSectionMm2).toBeGreaterThan(6);
    expect(line.voltDropPct).toBeLessThanOrEqual(3);
  });

  it("uses the published demo resistance in the voltage drop formula", () => {
    const resistance = resistanceOhmPerKm(2.5, "copper");
    const drop = voltDropV({ currentA: 16, lengthM: 100, resistanceOhmPerKm: resistance, phases: 1 });
    expect(drop).toBeCloseTo(2 * 16 * resistance * 0.1, 3);
  });
});

describe("costing, scheduling, and audit", () => {
  it("prices and schedules from catalog tools, then auditor matches", () => {
    const engineering = [engineerLine({ lineIndex: 0, line: lighting })];
    const costing = costEngineering(engineering);
    const schedule = scheduleProduction(engineering, "2026-12-28");
    expect(costing.totalGbp).toBeGreaterThan(costing.materialGbp);
    expect(schedule.leadTimeDays).toBeGreaterThan(0);
    const audit = auditQuote({
      intake: {
        customerName: "North Pier",
        contactName: null,
        projectRef: "NP-441",
        lines: [lighting],
        notes: null,
        ambiguities: [],
        injectionSuspected: false,
      },
      engineering,
      costing,
      schedule,
      todayIso: "2026-12-28",
      sourceText: "180 m of 3 core cable, 16 A",
    });
    expect(audit.passed).toBe(true);
    expect(audit.recomputedTotalGbp).toBe(costing.totalGbp);
  });

  it("auditor fails a tampered total", () => {
    const engineering = [engineerLine({ lineIndex: 0, line: lighting })];
    const costing = costEngineering(engineering);
    const schedule = scheduleProduction(engineering, "2026-12-28");
    const audit = auditQuote({
      intake: {
        customerName: null,
        contactName: null,
        projectRef: null,
        lines: [lighting],
        notes: null,
        ambiguities: [],
        injectionSuspected: false,
      },
      engineering,
      costing: { ...costing, totalGbp: 1 },
      schedule,
      todayIso: "2026-12-28",
      sourceText: "180 m of 3 core cable, 16 A",
    });
    expect(audit.passed).toBe(false);
  });
});
