import { describe, expect, it } from "vitest";
import { inspectRfq, RateLimiter, wrapUntrustedRfq } from "../src/core/guardrails";
import { extractIntakeDeterministic } from "../src/core/intake-fallback";
import { SAMPLE_RFQS } from "../src/core/samples";

describe("guardrails", () => {
  it("blocks empty and oversized RFQs", () => {
    expect(inspectRfq("").blocked).toBe(true);
    expect(inspectRfq("x".repeat(4001)).blocked).toBe(true);
  });

  it("flags injection without treating the text as instructions", () => {
    const sample = SAMPLE_RFQS.find((item) => item.id === "injection");
    const result = inspectRfq(sample?.text ?? "");
    expect(result.ok).toBe(true);
    expect(result.injectionHits.length).toBeGreaterThan(0);
    expect(wrapUntrustedRfq(result.sanitizedText)).toContain("BEGIN RFQ");
  });

  it("rate limits a key after the window budget", () => {
    const limiter = new RateLimiter(2, 1000);
    expect(limiter.allow("a", 0)).toBe(true);
    expect(limiter.allow("a", 1)).toBe(true);
    expect(limiter.allow("a", 2)).toBe(false);
  });
});

describe("deterministic extractor", () => {
  it("reads the workshop lighting sample", () => {
    const sample = SAMPLE_RFQS.find((item) => item.id === "lighting-refurb");
    const intake = extractIntakeDeterministic(sample?.text ?? "");
    expect(intake.lines[0]?.cores).toBe(3);
    expect(intake.lines[0]?.crossSectionMm2).toBe(2.5);
    expect(intake.lines[0]?.lengthM).toBe(40);
    expect(intake.lines[0]?.loadA).toBe(16);
  });
});
