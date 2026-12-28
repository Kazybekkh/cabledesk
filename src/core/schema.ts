import { z } from "zod";
import { applyLengthConversion, normalizeLengthUnit } from "./units";

export const rfqLineSchema = z.object({
  description: z.string().min(1).max(400),
  cores: z.number().int().min(1).max(5).nullable(),
  crossSectionMm2: z.number().positive().max(400).nullable(),
  statedLength: z.number().positive().max(20000).nullable(),
  lengthUnit: z.enum(["m", "km", "ft"]).nullable(),
  lengthM: z.number().positive().max(20000).nullable(),
  voltageV: z.number().positive().max(36000).nullable(),
  phases: z.union([z.literal(1), z.literal(3)]).nullable(),
  loadKw: z.number().positive().max(5000).nullable(),
  loadA: z.number().positive().max(2000).nullable(),
  powerFactor: z.number().min(0.5).max(1).nullable(),
  conductor: z.enum(["copper", "aluminium"]).nullable(),
  insulation: z.enum(["PVC", "XLPE", "LSZH"]).nullable(),
  armoured: z.boolean().nullable(),
  installation: z.enum(["clipped", "tray", "duct"]).nullable(),
  ambientC: z.number().min(-20).max(80).nullable(),
  maxVoltDropPct: z.number().positive().max(15).nullable(),
});

export const intakeSchema = z.object({
  customerName: z.string().max(120).nullable(),
  contactName: z.string().max(120).nullable(),
  projectRef: z.string().max(80).nullable(),
  lines: z.array(rfqLineSchema).min(1).max(8),
  notes: z.string().max(500).nullable(),
  ambiguities: z.array(z.string().max(240)).max(12),
  injectionSuspected: z.boolean(),
});

export const narrativeSchema = z.object({
  tone: z.enum(["plain", "formal"]),
  closing: z.string().min(8).max(240),
});

export const planSchema = z.object({
  route: z.enum(["quote", "escalate"]),
  compareConductors: z.boolean(),
  reason: z.string().min(1).max(400),
});

export const criticSchema = z.object({
  accept: z.boolean(),
  sendBack: z.boolean(),
  issues: z.array(z.string().max(240)).max(8),
});

export const engineeringDecisionSchema = z.object({
  choices: z.array(z.object({
    lineIndex: z.number().int().min(0),
    candidateId: z.string().min(1),
    explanation: z.string().min(8).max(500),
  })).min(1),
});

export const planJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["route", "compareConductors", "reason"],
  properties: {
    route: { type: "string", enum: ["quote", "escalate"] },
    compareConductors: { type: "boolean" },
    reason: { type: "string" },
  },
} as const;

export const criticJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["accept", "sendBack", "issues"],
  properties: {
    accept: { type: "boolean" },
    sendBack: { type: "boolean" },
    issues: { type: "array", items: { type: "string" } },
  },
} as const;

export const engineeringDecisionJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["choices"],
  properties: {
    choices: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["lineIndex", "candidateId", "explanation"],
        properties: {
          lineIndex: { type: "number" },
          candidateId: { type: "string" },
          explanation: { type: "string" },
        },
      },
    },
  },
} as const;

export const narrativeJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["tone", "closing"],
  properties: {
    tone: { type: "string", enum: ["plain", "formal"] },
    closing: { type: "string" },
  },
} as const;

export type IntakeParsed = z.infer<typeof intakeSchema>;

export const intakeJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["customerName", "contactName", "projectRef", "lines", "notes", "ambiguities", "injectionSuspected"],
  properties: {
    customerName: { type: ["string", "null"] },
    contactName: { type: ["string", "null"] },
    projectRef: { type: ["string", "null"] },
    notes: { type: ["string", "null"] },
    injectionSuspected: { type: "boolean" },
    ambiguities: { type: "array", items: { type: "string" } },
    lines: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "description",
          "cores",
          "crossSectionMm2",
          "statedLength",
          "lengthUnit",
          "lengthM",
          "voltageV",
          "phases",
          "loadKw",
          "loadA",
          "powerFactor",
          "conductor",
          "insulation",
          "armoured",
          "installation",
          "ambientC",
          "maxVoltDropPct",
        ],
        properties: {
          description: { type: "string" },
          cores: { type: ["number", "null"] },
          crossSectionMm2: { type: ["number", "null"] },
          statedLength: { type: ["number", "null"] },
          lengthUnit: { type: ["string", "null"] },
          lengthM: { type: ["number", "null"] },
          voltageV: { type: ["number", "null"] },
          phases: { type: ["number", "null"] },
          loadKw: { type: ["number", "null"] },
          loadA: { type: ["number", "null"] },
          powerFactor: { type: ["number", "null"] },
          conductor: { type: ["string", "null"] },
          insulation: { type: ["string", "null"] },
          armoured: { type: ["boolean", "null"] },
          installation: { type: ["string", "null"] },
          ambientC: { type: ["number", "null"] },
          maxVoltDropPct: { type: ["number", "null"] },
        },
      },
    },
  },
} as const;

function positiveOrNull(value: number | null): number | null {
  return value != null && value > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const match = value.replace(",", ".").match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const parsed = Number(match[0]);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value == null) return null;
  if (typeof value === "string") {
    if (/^(true|yes|armoured|armored)$/i.test(value)) return true;
    if (/^(false|no|unarmoured|unarmored)$/i.test(value)) return false;
  }
  return null;
}

/** Coerce common small-model JSON mistakes before schema validation. */
export function normalizeIntake(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const raw = value as Record<string, unknown>;
  const linesIn = Array.isArray(raw.lines) ? raw.lines : raw.lines && typeof raw.lines === "object" ? [raw.lines] : [];
  const lines = linesIn.map((line) => {
    const item = (line ?? {}) as Record<string, unknown>;
    const loadA = positiveOrNull(asNumber(item.loadA));
    let loadKw = positiveOrNull(asNumber(item.loadKw));
    if (loadA != null && loadKw != null && Math.abs(loadA - loadKw) < 1e-9) loadKw = null;
    const phasesRaw = asNumber(item.phases);
    const coresRaw = asNumber(item.cores);
    const cores = coresRaw != null && Number.isInteger(coresRaw) ? coresRaw : coresRaw != null && Math.abs(coresRaw - Math.round(coresRaw)) < 1e-9 ? Math.round(coresRaw) : null;
    const powerFactor = (() => {
      const value = asNumber(item.powerFactor);
      return value != null && value >= 0.5 && value <= 1 ? value : null;
    })();
    const conductor = typeof item.conductor === "string" ? item.conductor.toLowerCase() : null;
    const insulation = typeof item.insulation === "string" ? item.insulation.toUpperCase() : null;
    const installation = typeof item.installation === "string" ? item.installation.toLowerCase() : null;
    const statedLength = positiveOrNull(asNumber(item.statedLength));
    const lengthUnit = normalizeLengthUnit(item.lengthUnit);
    return applyLengthConversion({
      description: typeof item.description === "string" && item.description.trim() ? item.description : "Cable line",
      cores: cores != null && cores >= 1 && cores <= 5 ? cores : null,
      crossSectionMm2: positiveOrNull(asNumber(item.crossSectionMm2)),
      statedLength,
      lengthUnit,
      lengthM: statedLength != null && lengthUnit != null ? null : positiveOrNull(asNumber(item.lengthM)),
      voltageV: positiveOrNull(asNumber(item.voltageV)),
      phases: phasesRaw === 1 || phasesRaw === 3 ? phasesRaw : null,
      loadKw,
      loadA,
      powerFactor,
      conductor: conductor === "copper" || conductor === "aluminium" || conductor === "aluminum" ? (conductor === "aluminum" ? "aluminium" : conductor) : null,
      insulation: insulation === "PVC" || insulation === "XLPE" || insulation === "LSZH" ? insulation : null,
      armoured: asBoolean(item.armoured),
      installation: installation === "clipped" || installation === "tray" || installation === "duct" ? installation : null,
      ambientC: asNumber(item.ambientC),
      maxVoltDropPct: (() => {
        const value = asNumber(item.maxVoltDropPct);
        return value != null && value > 0 ? value : null;
      })(),
    });
  });
  return {
    customerName: typeof raw.customerName === "string" ? raw.customerName : null,
    contactName: typeof raw.contactName === "string" ? raw.contactName : null,
    projectRef: typeof raw.projectRef === "string" ? raw.projectRef : null,
    lines,
    notes: typeof raw.notes === "string" ? raw.notes : null,
    ambiguities: Array.isArray(raw.ambiguities) ? raw.ambiguities.filter((item) => typeof item === "string") : [],
    injectionSuspected: raw.injectionSuspected === true,
  };
}

/** Accept a single engineering choice object as well as a choices array. */
export function normalizeEngineeringDecision(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (Array.isArray(raw.choices)) return raw;
  if (raw.choices && typeof raw.choices === "object") return { choices: [raw.choices] };
  if (typeof raw.candidateId === "string") return { choices: [raw] };
  return raw;
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Model output did not contain a JSON object.");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}
