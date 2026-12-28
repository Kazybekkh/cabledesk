import { engineerLine } from "../src/core/tools/engineering";
import type { RfqLine } from "../src/core/types";

function line(partial: Partial<RfqLine> & Pick<RfqLine, "cores" | "lengthM" | "voltageV" | "phases">): RfqLine {
  return {
    description: "eval",
    crossSectionMm2: null,
    statedLength: partial.lengthM,
    lengthUnit: "m",
    loadKw: null,
    loadA: null,
    powerFactor: null,
    conductor: "copper",
    insulation: "PVC",
    armoured: false,
    installation: "clipped",
    ambientC: 30,
    maxVoltDropPct: null,
    ...partial,
  };
}

const TRUTH: Record<string, RfqLine> = {
  "lighting-refurb": line({ cores: 3, crossSectionMm2: 2.5, lengthM: 40, voltageV: 230, phases: 1, loadA: 16 }),
  "long-run": line({ cores: 4, crossSectionMm2: 6, lengthM: 240, voltageV: 400, phases: 3, loadA: 28, insulation: "XLPE", armoured: true, maxVoltDropPct: 3 }),
  "high-value": line({ cores: 4, crossSectionMm2: 95, lengthM: 180, voltageV: 400, phases: 3, loadA: 180, insulation: "XLPE", armoured: true, installation: "tray" }),
  "lszh-control": line({ cores: 5, crossSectionMm2: 1.5, lengthM: 30, voltageV: 230, phases: 1, loadA: 8, insulation: "LSZH" }),
  "short-socket": line({ cores: 3, crossSectionMm2: 2.5, lengthM: 12, voltageV: 230, phases: 1, loadA: 13, ambientC: 25 }),
  "oversized-request": line({ cores: 3, crossSectionMm2: 6, lengthM: 18, voltageV: 230, phases: 1, loadA: 12 }),
  "messy-spelled": line({ cores: 3, crossSectionMm2: 2.5, lengthM: 40, voltageV: 230, phases: 1, loadA: 16 }),
  "messy-reordered": line({ cores: 3, crossSectionMm2: 2.5, lengthM: 40, voltageV: 230, phases: 1, loadA: 16 }),
};

export function expectedSizeMm2(caseId: string): number | null {
  const spec = TRUTH[caseId];
  if (!spec) return null;
  return engineerLine({ lineIndex: 0, line: spec }).selectedCrossSectionMm2;
}
