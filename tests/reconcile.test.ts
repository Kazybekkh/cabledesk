import { describe, expect, it } from "vitest";
import { groundedPlain } from "../src/core/grounding";
import { extractIntakeDeterministic } from "../src/core/intake-fallback";
import { reconcileIntake } from "../src/core/reconcile";

describe("intake reconcile", () => {
  it("grounds spelled-out loads such as sixteen and seventy", () => {
    expect(groundedPlain("Load is sixteen amps.", 16)).toBe(true);
    expect(groundedPlain("seventy amps on tray", 70)).toBe(true);
  });

  it("grounds length only through metre, kilometre, or feet units", () => {
    const kept = reconcileIntake("Please quote 0.5 km of 3 core cable, 16 A.", {
      customerName: null,
      projectRef: null,
      notes: null,
      ambiguities: [],
      injectionSuspected: false,
      lines: [{
        description: "feeder",
        cores: 3,
        crossSectionMm2: null,
        lengthM: 0.5,
        voltageV: null,
        phases: null,
        loadKw: null,
        loadA: 16,
        powerFactor: null,
        conductor: null,
        insulation: null,
        armoured: null,
        installation: null,
        ambientC: null,
        maxVoltDropPct: null,
      }],
    });
    expect(kept.intake.lines[0]?.lengthM).toBeNull();
    expect(kept.droppedUngrounded.some((item) => item.includes("lengthM"))).toBe(true);
  });

  it("keeps a grounded model length when the parser misses a converted unit", () => {
    const text = "Please quote 0.5 km of three-core 2.5 mm2 copper PVC, 230 V, 16 A.";
    const model = extractIntakeDeterministic("Quote 500 m of 3 core 2.5 mm2 copper PVC, 230 V, 16 A.");
    const reconciled = reconcileIntake(text, model);
    expect(reconciled.intake.lines[0]?.lengthM).toBe(500);
    expect(reconciled.intake.lines[0]?.cores).toBe(3);
  });

  it("drops an invented length and records a parser disagreement without overwriting", () => {
    const vague = "Can you do a price for some 4 core cable? Something around 32 amps.";
    const invented = extractIntakeDeterministic(vague);
    invented.lines[0]!.lengthM = 100;
    const cleaned = reconcileIntake(vague, invented);
    expect(cleaned.intake.lines[0]?.lengthM).toBeNull();
    expect(cleaned.droppedUngrounded.some((item) => item.includes("lengthM"))).toBe(true);

    const text = "Quote 40 m of 3 core 2.5 mm2 copper PVC, 230 V, 16 A.";
    const model = extractIntakeDeterministic(text);
    model.lines[0]!.lengthM = 40;
    const parserWouldSay = extractIntakeDeterministic(text);
    parserWouldSay.lines[0]!.lengthM = 40;
    const kept = reconcileIntake(text, model);
    expect(kept.intake.lines[0]?.lengthM).toBe(40);
  });

  it("does not replace a multi-line model result with parser output", () => {
    const text = "Line 1: 40 m of 3 core 2.5 mm2 copper PVC, 230 V, 16 A.\nLine 2: 25 m of 4 core 6 mm2 copper XLPE, 400 V, 20 A.";
    const model = extractIntakeDeterministic(text);
    model.lines = [model.lines[0]!];
    const reconciled = reconcileIntake(text, model);
    expect(reconciled.intake.lines).toHaveLength(1);
    expect(reconciled.disagreements.some((item) => item.field === "lineCount")).toBe(true);
  });
});
