import { extractIntakeDeterministic } from "./intake-fallback";
import { groundedCores, groundedLengthM, groundedPlain, groundedSize } from "./grounding";
import { applyLengthConversion } from "./units";
import type { IntakeResult, RfqLine } from "./types";

export interface FieldDisagreement {
  lineIndex: number;
  field: string;
  modelValue: string | number | boolean | null;
  parserValue: string | number | boolean | null;
}

export interface ReconcileResult {
  intake: IntakeResult;
  disagreements: FieldDisagreement[];
  filledGaps: string[];
  droppedUngrounded: string[];
  glossary: string[];
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 0.051;
  return a === b;
}

function groundedField(text: string, field: keyof RfqLine, value: unknown): boolean {
  if (value == null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value !== "number") return true;
  if (field === "lengthM") return groundedLengthM(text, value);
  if (field === "cores") return groundedCores(text, value);
  if (field === "crossSectionMm2") return groundedSize(text, value);
  if (field === "phases") {
    if (value === 1) return /\bsingle[\s-]*phase\b|\b1[\s-]*phase\b|\b1ph\b/i.test(text) || groundedPlain(text, 1);
    if (value === 3) return /\bthree[\s-]*phase\b|\b3[\s-]*phase\b|\b3ph\b/i.test(text) || groundedPlain(text, 3);
  }
  if (field === "loadA" || field === "loadKw" || field === "voltageV" || field === "ambientC" || field === "maxVoltDropPct" || field === "powerFactor") {
    return groundedPlain(text, value);
  }
  return true;
}

const CHECKED_FIELDS: Array<keyof RfqLine> = [
  "cores",
  "crossSectionMm2",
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
];

/**
 * Keep the model extraction as the primary result. Deterministic parsing may
 * fill a gap or show a disagreement, but it must not silently overwrite a
 * grounded model value.
 */
export function reconcileIntake(text: string, intake: IntakeResult): ReconcileResult {
  const evidence = extractIntakeDeterministic(text);
  const disagreements: FieldDisagreement[] = [];
  const filledGaps: string[] = [];
  const droppedUngrounded: string[] = [];

  if (intake.lines.length !== evidence.lines.length && evidence.lines.length > 1) {
    disagreements.push({
      lineIndex: 0,
      field: "lineCount",
      modelValue: intake.lines.length,
      parserValue: evidence.lines.length,
    });
  }

  const glossary: string[] = [];
  const lines = intake.lines.map((line, index) => {
    const parserLine = evidence.lines[index] ?? (evidence.lines.length === 1 ? evidence.lines[0] : undefined);
    const next = applyLengthConversion({ ...line });
    for (const field of CHECKED_FIELDS) {
      const modelValue = next[field];
      const parserValue = parserLine?.[field] ?? null;
      if (modelValue != null && !groundedField(text, field, modelValue)) {
        droppedUngrounded.push(`Line ${index + 1} ${field} ${String(modelValue)} is not grounded in the RFQ.`);
        (next[field] as unknown) = null;
      }
      const kept = next[field];
      if (kept == null && parserValue != null && groundedField(text, field, parserValue)) {
        (next[field] as unknown) = parserValue;
        filledGaps.push(`Line ${index + 1} ${field}`);
        continue;
      }
      if (kept != null && parserValue != null && !sameValue(kept, parserValue)) {
        disagreements.push({
          lineIndex: index,
          field,
          modelValue: kept as string | number | boolean,
          parserValue: parserValue as string | number | boolean,
        });
      }
    }
    if (parserLine?.armoured === true && next.armoured !== true) {
      next.armoured = true;
      glossary.push(`Line ${index + 1} armoured set true from the explicit RFQ term SWA or armoured.`);
    }
    return next;
  });

  return {
    intake: {
      ...intake,
      customerName: evidence.customerName ?? intake.customerName,
      contactName: intake.contactName ?? evidence.contactName,
      projectRef: intake.projectRef ?? evidence.projectRef,
      lines,
    },
    disagreements: disagreements.filter((item) => !(item.field === "armoured" && glossary.length > 0)),
    filledGaps,
    droppedUngrounded,
    glossary,
  };
}
