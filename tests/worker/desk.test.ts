import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

function mockAi() {
  return vi.spyOn(env.AI, "run").mockImplementation(async (_model, input) => {
    const body = input as { response_format?: { json_schema?: { required?: string[] } }; messages?: Array<{ content: string }> };
    const required = body.response_format?.json_schema?.required ?? [];
    if (required.includes("route")) {
      return { response: { route: "quote", compareConductors: false, reason: "Enough facts to quote." } };
    }
    if (required.includes("accept")) {
      return { response: { accept: true, sendBack: false, issues: [] } };
    }
    if (required.includes("choices")) {
      const text = body.messages?.at(-1)?.content ?? "{}";
      const payload = JSON.parse(text) as { candidates?: Array<{ id: string; lineIndex: number; feasible: boolean }> };
      const candidate = payload.candidates?.find((item) => item.feasible);
      return { response: { choices: [{ lineIndex: 0, candidateId: candidate?.id ?? "0:copper:2.5", explanation: "Selected the feasible copper design produced by the sizing tools." }] } };
    }
    if (required.includes("narrative")) {
      return { response: { narrative: "Checked quote total is included after the tools finish. The commercial note uses only supplied figures and stays above twenty characters." } };
    }
    return {
      response: {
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
          loadKw: null,
          loadA: 16,
          powerFactor: null,
          conductor: "copper",
          insulation: "PVC",
          armoured: false,
          installation: "clipped",
          ambientC: 30,
          maxVoltDropPct: null,
        }],
      },
    };
  });
}

describe("worker desk", () => {
  it("serves committed evaluation results", async () => {
    const response = await exports.default.fetch("https://cabledesk.test/api/eval");
    expect(response.status).toBe(200);
    const body = await response.json() as { total: number };
    expect(body.total).toBeGreaterThanOrEqual(10);
  });

  it("scopes runs to the browser session and completes a mocked Workers AI quote", async () => {
    mockAi();
    const created = await exports.default.fetch("https://cabledesk.test/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Hi, this is Maya Chen at North Pier Fabrication. Please quote 40 m of 3 core 2.5 mm2 copper PVC cable for a 230 V single phase lighting circuit. Load is about 16 A. Clipped direct, ambient 30 C. Ref NP-441.",
      }),
    });
    expect(created.status).toBe(202);
    const cookie = created.headers.get("set-cookie") ?? "";
    const { id } = await created.json() as { id: string };
    const stub = env.RUNS.getByName(id);
    await runDurableObjectAlarm(stub);

    const own = await exports.default.fetch(`https://cabledesk.test/api/runs/${id}`, { headers: { cookie } });
    expect(own.status).toBe(200);
    const state = await own.json() as { status: string; quote: { costing: { totalGbp: number } } | null };
    expect(["approved", "awaiting_approval"]).toContain(state.status);
    expect(state.quote?.costing.totalGbp).toBeGreaterThan(0);

    const stranger = await exports.default.fetch(`https://cabledesk.test/api/runs/${id}`, {
      headers: { cookie: "cabledesk_session=ses_someone_else" },
    });
    expect(stranger.status).toBe(404);
  });

  it("rejects an invalid run body", async () => {
    const response = await exports.default.fetch("https://cabledesk.test/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: 12 }),
    });
    expect(response.status).toBe(400);
  });
});
