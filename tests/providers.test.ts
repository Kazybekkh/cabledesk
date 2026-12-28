import { describe, expect, it } from "vitest";
import { estimateNeurons, workersAiNeurons, workersAiText } from "../src/core/providers/http";
import { proseProblems } from "../src/core/prose";
import { engineeringDecisionJsonSchema, normalizeEngineeringDecision, normalizeIntake } from "../src/core/schema";
import { lengthToMetres } from "../src/core/units";

describe("Workers AI response shapes", () => {
  it("reads a Cloudflare JSON Mode object", () => {
    expect(workersAiText({ response: { route: "quote" } })).toContain("quote");
  });

  it("reads an OpenAI-style completion", () => {
    expect(workersAiText({ choices: [{ message: { content: "{\"accept\":true}" } }] })).toBe("{\"accept\":true}");
  });

  it("prefers choices content when Llama also returns a response object", () => {
    const text = workersAiText({
      response: { route: "escalate" },
      choices: [{ message: { content: "{\"route\":\"quote\"}" } }],
    });
    expect(text).toContain("quote");
  });

  it("reads gpt-oss content and ignores reasoning fields", () => {
    const text = workersAiText({
      choices: [{ message: { content: "{\"cores\":3}", reasoning: "thinking about cores", reasoning_content: "thinking about cores" } }],
    });
    expect(text).toBe("{\"cores\":3}");
  });

  it("reads a reasoning output array and ignores the reasoning item", () => {
    const text = workersAiText({
      output: [
        { type: "reasoning", content: "thinking" },
        { type: "message", content: "{\"narrative\":\"Checked total is 66.55 GBP after the auditor finished.\"}" },
      ],
    });
    expect(text).toContain("66.55");
  });

  it("unwraps a REST result envelope", () => {
    expect(workersAiText({ success: true, result: { response: "{\"route\":\"escalate\"}" } })).toContain("escalate");
  });

  it("reads reported neurons and estimates them from token counts when neurons are absent", () => {
    expect(workersAiNeurons({ usage: { neurons: 12.5 } })).toBe(12.5);
    expect(workersAiNeurons({ result: { usage: { prompt_tokens: 1000, completion_tokens: 100 } } }, "@cf/meta/llama-3.3-70b-instruct-fp8-fast"))
      .toBeCloseTo(estimateNeurons("@cf/meta/llama-3.3-70b-instruct-fp8-fast", 1000, 100), 6);
  });
});

describe("intake normalization", () => {
  it("turns unstated zeros into null so the first schema check can pass", () => {
    const normalized = normalizeIntake({
      customerName: "North Pier Fabrication",
      projectRef: "NP-441",
      notes: null,
      ambiguities: [],
      injectionSuspected: false,
      lines: [{
        description: "lighting",
        cores: 3,
        crossSectionMm2: 2.5,
        lengthM: 40,
        voltageV: 230,
        phases: 1,
        loadKw: 0,
        loadA: 16,
        powerFactor: 0,
        conductor: "copper",
        insulation: "PVC",
        armoured: false,
        installation: "clipped",
        ambientC: 30,
        maxVoltDropPct: 0,
      }],
    }) as { lines: Array<{ loadKw: number | null; maxVoltDropPct: number | null }> };
    expect(normalized.lines[0]?.loadKw).toBeNull();
    expect(normalized.lines[0]?.maxVoltDropPct).toBeNull();
  });

  it("converts stated kilometres and feet to metres in code", () => {
    expect(lengthToMetres(0.5, "km")).toBe(500);
    expect(lengthToMetres(130, "ft")).toBe(39.624);
  });

  it("requires a non-empty engineering choices array and accepts a single choice object", () => {
    expect(engineeringDecisionJsonSchema.properties.choices.minItems).toBe(1);
    expect(normalizeEngineeringDecision({
      lineIndex: 0,
      candidateId: "0:copper:2.5",
      explanation: "Selected the feasible copper design produced by the sizing tools.",
    })).toEqual({
      choices: [{
        lineIndex: 0,
        candidateId: "0:copper:2.5",
        explanation: "Selected the feasible copper design produced by the sizing tools.",
      }],
    });
  });

  it("rejects a quote note that uses the wrong unit", () => {
    const problems = proseProblems("your order for 2.5 square meters of cable", [
      { value: 2.5, units: ["mm2"] },
    ]);
    expect(problems.length).toBeGreaterThan(0);
  });
});
