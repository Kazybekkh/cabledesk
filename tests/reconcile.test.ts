import { describe, expect, it } from "vitest";
import { extractIntakeDeterministic } from "../src/core/intake-fallback";
import { reconcileIntake } from "../src/core/reconcile";

describe("intake reconcile", () => {
  it("forces SWA armour and drops an invented length", () => {
    const text = "Quote 240 metres of 4 core 6 mm2 copper XLPE SWA, 400 V 3 phase, 28 A continuous.";
    const model = extractIntakeDeterministic(text);
    model.lines[0]!.armoured = false;
    const reconciled = reconcileIntake(text, model);
    expect(reconciled.lines[0]?.armoured).toBe(true);
    expect(reconciled.lines[0]?.lengthM).toBe(240);

    const vague = "Can you do a price for some 4 core cable? Something around 32 amps.";
    const invented = extractIntakeDeterministic(vague);
    invented.lines[0]!.lengthM = 100;
    const cleaned = reconcileIntake(vague, invented);
    expect(cleaned.lines[0]?.lengthM).toBeNull();
  });
});
