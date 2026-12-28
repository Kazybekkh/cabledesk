import { findCatalogItem } from "../catalog";
import {
  ALUMINIUM_AMPACITY_FACTOR,
  ALUMINIUM_FACTOR,
  AMPACITY_CU_XLPE_CLIPPED,
  ARMOUR_FACTOR,
  COPPER_RESISTANCE_OHM_PER_KM,
  DUCT_FACTOR,
  LSZH_FACTOR,
  PVC_FACTOR,
  STANDARD_SIZES_MM2,
  TRAY_FACTOR,
  ambientFactor,
  isStandardSize,
} from "../standards";
import type {
  CheckResult,
  Conductor,
  EngineeringLine,
  Installation,
  Insulation,
  Phases,
  RfqLine,
} from "../types";

export class ToolError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export interface EngineeringInput {
  lineIndex: number;
  line: RfqLine;
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function designCurrentA(line: RfqLine, voltageV: number, phases: Phases): number {
  if (line.loadA && line.loadA > 0) return line.loadA;
  if (line.loadKw && line.loadKw > 0) {
    const pf = line.powerFactor ?? 0.85;
    if (phases === 3) return (line.loadKw * 1000) / (Math.sqrt(3) * voltageV * pf);
    return (line.loadKw * 1000) / (voltageV * pf);
  }
  throw new ToolError("Line is missing both load current and load power.", false);
}

export function resistanceOhmPerKm(crossSectionMm2: number, conductor: Conductor): number {
  const copper = COPPER_RESISTANCE_OHM_PER_KM[crossSectionMm2];
  if (!copper) throw new ToolError(`No demo resistance for ${crossSectionMm2} mm2.`, false);
  return conductor === "aluminium" ? copper * ALUMINIUM_FACTOR : copper;
}

export function ampacityA(input: {
  crossSectionMm2: number;
  conductor: Conductor;
  insulation: Insulation;
  armoured: boolean;
  installation: Installation;
  ambientC: number;
}): number {
  const base = AMPACITY_CU_XLPE_CLIPPED[input.crossSectionMm2];
  if (!base) throw new ToolError(`No demo ampacity for ${input.crossSectionMm2} mm2.`, false);
  let value = base;
  if (input.insulation === "PVC") value *= PVC_FACTOR;
  if (input.insulation === "LSZH") value *= LSZH_FACTOR;
  if (input.conductor === "aluminium") value *= ALUMINIUM_AMPACITY_FACTOR;
  if (input.installation === "tray") value *= TRAY_FACTOR;
  if (input.installation === "duct") value *= DUCT_FACTOR;
  if (input.armoured) value *= ARMOUR_FACTOR;
  value *= ambientFactor(input.insulation, input.ambientC);
  return round(value, 2);
}

export function voltDropV(input: {
  currentA: number;
  lengthM: number;
  resistanceOhmPerKm: number;
  phases: Phases;
}): number {
  const resistanceOhm = (input.resistanceOhmPerKm * input.lengthM) / 1000;
  const drop = input.phases === 3 ? Math.sqrt(3) * input.currentA * resistanceOhm : 2 * input.currentA * resistanceOhm;
  return round(drop, 3);
}

function selectSize(args: {
  requested: number | null;
  currentA: number;
  lengthM: number;
  voltageV: number;
  phases: Phases;
  conductor: Conductor;
  insulation: Insulation;
  armoured: boolean;
  installation: Installation;
  ambientC: number;
  maxVoltDropPct: number;
}): { size: number; ampacity: number; resistance: number; dropV: number; dropPct: number } {
  const candidates = STANDARD_SIZES_MM2.filter((size) => (args.requested ? size + 1e-9 >= args.requested : true));
  for (const size of candidates) {
    if (args.conductor === "aluminium" && size < 16) continue;
    const ampacity = ampacityA({ ...args, crossSectionMm2: size });
    const resistance = resistanceOhmPerKm(size, args.conductor);
    const dropV = voltDropV({
      currentA: args.currentA,
      lengthM: args.lengthM,
      resistanceOhmPerKm: resistance,
      phases: args.phases,
    });
    const dropPct = (dropV / args.voltageV) * 100;
    if (ampacity + 1e-9 >= args.currentA && dropPct <= args.maxVoltDropPct + 1e-9) {
      return { size, ampacity, resistance, dropV, dropPct: round(dropPct, 3) };
    }
  }
  throw new ToolError("No catalog size satisfies ampacity and voltage drop for this line.", false);
}

export function engineerLine(input: EngineeringInput): EngineeringLine {
  const { line, lineIndex } = input;
  const assumptions: string[] = [];
  const checks: CheckResult[] = [];

  if (line.lengthM == null) throw new ToolError("Length is required before engineering can size the cable.", false);
  if (line.cores == null) throw new ToolError("Core count is required before engineering can size the cable.", false);

  const phases: Phases = line.phases ?? (line.voltageV && line.voltageV <= 250 ? 1 : 3);
  if (line.phases == null) assumptions.push(`Phases were not stated. Demo default is ${phases}.`);

  const voltageV = line.voltageV ?? (phases === 1 ? 230 : 400);
  if (line.voltageV == null) assumptions.push(`Voltage was not stated. Demo default is ${voltageV} V.`);

  const conductor: Conductor = line.conductor ?? "copper";
  if (line.conductor == null) assumptions.push("Conductor was not stated. Demo default is copper.");

  const insulation: Insulation = line.insulation ?? (line.armoured ? "XLPE" : "PVC");
  if (line.insulation == null) assumptions.push(`Insulation was not stated. Demo default is ${insulation}.`);

  const armoured = line.armoured ?? (insulation === "XLPE" && conductor === "copper");
  if (line.armoured == null) assumptions.push(`Armour was not stated. Demo default is ${armoured ? "armoured" : "unarmoured"}.`);

  const installation: Installation = line.installation ?? "clipped";
  if (line.installation == null) assumptions.push("Installation method was not stated. Demo default is clipped direct.");

  const ambientC = line.ambientC ?? 30;
  if (line.ambientC == null) assumptions.push("Ambient temperature was not stated. Demo default is 30 C.");

  const maxVoltDropPct = line.maxVoltDropPct ?? 5;
  if (line.maxVoltDropPct == null) assumptions.push("Voltage drop limit was not stated. Demo default is 5 percent.");

  if (line.crossSectionMm2 != null && !isStandardSize(line.crossSectionMm2)) {
    throw new ToolError(`Requested size ${line.crossSectionMm2} mm2 is not a demo standard size.`, false);
  }

  const currentA = round(designCurrentA(line, voltageV, phases), 3);
  const selected = selectSize({
    requested: line.crossSectionMm2,
    currentA,
    lengthM: line.lengthM,
    voltageV,
    phases,
    conductor,
    insulation,
    armoured,
    installation,
    ambientC,
    maxVoltDropPct,
  });

  const catalog = findCatalogItem({
    conductor,
    insulation,
    armoured,
    cores: line.cores,
    crossSectionMm2: selected.size,
  });
  if (!catalog) {
    throw new ToolError("No synthetic catalog item matches the engineered construction.", false);
  }

  checks.push({
    id: "ampacity",
    label: "Ampacity covers design current",
    pass: selected.ampacity + 1e-9 >= currentA,
    detail: `${selected.ampacity} A available against ${currentA} A design current.`,
  });
  checks.push({
    id: "volt-drop",
    label: "Voltage drop within limit",
    pass: selected.dropPct <= maxVoltDropPct + 1e-9,
    detail: `${selected.dropPct}% drop against a ${maxVoltDropPct}% limit.`,
  });
  checks.push({
    id: "voltage-range",
    label: "Voltage within demo LV range",
    pass: voltageV <= 1000,
    detail: `${voltageV} V. Demo catalog is low voltage only.`,
  });
  if (line.crossSectionMm2 != null && selected.size > line.crossSectionMm2) {
    checks.push({
      id: "upsized",
      label: "Requested size increased",
      pass: true,
      detail: `Customer asked for ${line.crossSectionMm2} mm2. Engineering selected ${selected.size} mm2.`,
    });
  }

  return {
    lineIndex,
    description: line.description,
    cores: line.cores,
    lengthM: line.lengthM,
    voltageV,
    phases,
    designCurrentA: currentA,
    conductor,
    insulation,
    armoured,
    installation,
    ambientC,
    selectedCrossSectionMm2: selected.size,
    requestedCrossSectionMm2: line.crossSectionMm2,
    ampacityA: selected.ampacity,
    resistanceOhmPerKm: selected.resistance,
    voltDropV: selected.dropV,
    voltDropPct: selected.dropPct,
    maxVoltDropPct,
    sku: catalog.sku,
    checks,
    assumptions,
  };
}
