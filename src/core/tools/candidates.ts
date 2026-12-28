import { catalogBySku, findCatalogItem } from "../catalog";
import { engineerLine } from "./engineering";
import type { DesignCandidate, RfqLine } from "../types";

export function buildCandidates(line: RfqLine, lineIndex: number, compareConductors: boolean): DesignCandidate[] {
  const conductors = compareConductors || line.conductor == null
    ? (["copper", "aluminium"] as const)
    : [line.conductor];
  const candidates: DesignCandidate[] = [];
  for (const conductor of conductors) {
    try {
      const engineered = engineerLine({ lineIndex, line: { ...line, conductor } });
      const item = catalogBySku(engineered.sku) ?? findCatalogItem({
        conductor,
        insulation: engineered.insulation,
        armoured: engineered.armoured,
        cores: engineered.cores,
        crossSectionMm2: engineered.selectedCrossSectionMm2,
      });
      if (!item) continue;
      candidates.push({
        id: `${lineIndex}:${conductor}:${engineered.selectedCrossSectionMm2}`,
        lineIndex,
        conductor,
        crossSectionMm2: engineered.selectedCrossSectionMm2,
        sku: engineered.sku,
        ampacityA: engineered.ampacityA,
        voltDropPct: engineered.voltDropPct,
        estimatedMaterialGbp: Number((item.pricePerMetreGbp * engineered.lengthM).toFixed(2)),
        feasible: engineered.checks.every((check) => check.pass),
        note: `${conductor} ${engineered.selectedCrossSectionMm2} mm2, drop ${engineered.voltDropPct}%, material ${item.pricePerMetreGbp} GBP/m`,
      });
    } catch {
      candidates.push({
        id: `${lineIndex}:${conductor}:none`,
        lineIndex,
        conductor,
        crossSectionMm2: 0,
        sku: "",
        ampacityA: 0,
        voltDropPct: 0,
        estimatedMaterialGbp: 0,
        feasible: false,
        note: `${conductor} has no feasible catalog design for this line.`,
      });
    }
  }
  return candidates;
}
