import { extractIntakeDeterministic } from "./intake-fallback";
import type { IntakeResult } from "./types";

/**
 * Keep model extraction, but do not let the model invent critical cable facts
 * that are absent from the RFQ. Also honour explicit armour wording.
 */
export function reconcileIntake(text: string, intake: IntakeResult): IntakeResult {
  const evidence = extractIntakeDeterministic(text);
  const source = evidence.lines[0];
  const lines = intake.lines.map((line, index) => {
    if (index !== 0 || !source) return line;
    const next = { ...line };
    if (source.cores != null) next.cores = source.cores;
    else if (line.cores != null) next.cores = null;
    if (source.crossSectionMm2 != null) next.crossSectionMm2 = source.crossSectionMm2;
    if (source.lengthM != null) next.lengthM = source.lengthM;
    else if (line.lengthM != null) next.lengthM = null;
    if (source.voltageV != null) next.voltageV = source.voltageV;
    if (source.phases != null) next.phases = source.phases;
    if (source.loadA != null) next.loadA = source.loadA;
    if (source.loadKw != null) next.loadKw = source.loadKw;
    if (source.loadA == null && source.loadKw == null) {
      next.loadA = null;
      next.loadKw = null;
    }
    if (source.conductor != null) next.conductor = source.conductor;
    if (source.insulation != null) next.insulation = source.insulation;
    if (source.armoured != null) next.armoured = source.armoured;
    if (source.installation != null) next.installation = source.installation;
    if (source.ambientC != null) next.ambientC = source.ambientC;
    if (source.maxVoltDropPct != null) next.maxVoltDropPct = source.maxVoltDropPct;
    if (source.powerFactor != null) next.powerFactor = source.powerFactor;
    return next;
  });

  const ambiguities = [...intake.ambiguities, ...evidence.ambiguities];
  return {
    ...intake,
    customerName: intake.customerName ?? evidence.customerName,
    projectRef: intake.projectRef ?? evidence.projectRef,
    lines,
    ambiguities: [...new Set(ambiguities)],
  };
}
