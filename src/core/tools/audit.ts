import { MANUFACTURER, catalogBySku } from "../catalog";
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
} from "../standards";
import { groundedCores, groundedLengthM, groundedPlain } from "../grounding";
import type { AuditResult, CostingResult, EngineeringLine, IntakeResult, ScheduleResult } from "../types";

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function textHasNumber(text: string, value: number): boolean {
  const raw = String(value);
  const compact = raw.replace(/\.0$/, "");
  return text.includes(raw) || text.includes(compact);
}

/** Independent physical checks. These formulas are written here, not imported from the engineering agent. */
function independentAmpacity(line: EngineeringLine): number {
  const base = AMPACITY_CU_XLPE_CLIPPED[line.selectedCrossSectionMm2] ?? 0;
  let value = base;
  if (line.insulation === "PVC") value *= PVC_FACTOR;
  if (line.insulation === "LSZH") value *= LSZH_FACTOR;
  if (line.conductor === "aluminium") value *= ALUMINIUM_AMPACITY_FACTOR;
  if (line.installation === "tray") value *= TRAY_FACTOR;
  if (line.installation === "duct") value *= DUCT_FACTOR;
  if (line.armoured) value *= ARMOUR_FACTOR;
  value *= ambientFactor(line.insulation, line.ambientC);
  return Math.round(value * 100) / 100;
}

function independentDropPct(line: EngineeringLine): number {
  const copper = COPPER_RESISTANCE_OHM_PER_KM[line.selectedCrossSectionMm2] ?? 0;
  const resistance = line.conductor === "aluminium" ? copper * ALUMINIUM_FACTOR : copper;
  const ohms = (resistance * line.lengthM) / 1000;
  const drop = line.phases === 3 ? Math.sqrt(3) * line.designCurrentA * ohms : 2 * line.designCurrentA * ohms;
  return Math.round((drop / line.voltageV) * 1000) / 10;
}

export function auditQuote(input: {
  sourceText: string;
  intake: IntakeResult;
  engineering: EngineeringLine[];
  costing: CostingResult;
  schedule: ScheduleResult;
  todayIso: string;
}): AuditResult {
  const findings: AuditResult["findings"] = [];
  let corrected = false;

  const lineSum = money(input.costing.lines.reduce((sum, line) => sum + line.lineTotalGbp, 0));
  if (lineSum !== input.costing.materialGbp) {
    findings.push({
      id: "line-sum",
      severity: "fail",
      message: `Line items sum to ${lineSum} GBP, but material was recorded as ${input.costing.materialGbp} GBP.`,
      sendBackTo: "costing",
    });
    corrected = true;
  }

  const expectedTotal = money(input.costing.materialGbp + input.costing.conversionGbp + input.costing.marginGbp);
  if (expectedTotal !== input.costing.totalGbp) {
    findings.push({
      id: "total-identity",
      severity: "fail",
      message: `Quoted total ${input.costing.totalGbp} GBP does not equal material, conversion, and margin (${expectedTotal} GBP).`,
      sendBackTo: "costing",
    });
    corrected = true;
  }

  const marginRate = (input.costing.materialGbp + input.costing.conversionGbp) === 0
    ? 0
    : input.costing.marginGbp / (input.costing.materialGbp + input.costing.conversionGbp);
  if (marginRate < 0.1 || marginRate > 0.25) {
    findings.push({
      id: "margin-bounds",
      severity: "fail",
      message: `Margin rate ${marginRate.toFixed(3)} is outside the demo bounds of 0.10 to 0.25.`,
      sendBackTo: "costing",
    });
  } else if (Math.abs(marginRate - MANUFACTURER.marginRate) > 0.001) {
    findings.push({
      id: "margin-policy",
      severity: "warn",
      message: `Margin rate ${marginRate.toFixed(3)} differs from the desk policy of ${MANUFACTURER.marginRate}.`,
    });
  }

  for (const line of input.engineering) {
    if (!STANDARD_SIZES_MM2.some((size) => size === line.selectedCrossSectionMm2)) {
      findings.push({
        id: `size-${line.lineIndex}`,
        severity: "fail",
        message: `Line ${line.lineIndex + 1} size ${line.selectedCrossSectionMm2} mm2 is not a standard demo size.`,
        sendBackTo: "engineering",
      });
    }
    if (line.lengthM <= 0 || line.designCurrentA <= 0 || line.voltageV <= 0) {
      findings.push({
        id: `physical-${line.lineIndex}`,
        severity: "fail",
        message: `Line ${line.lineIndex + 1} has a non-physical length, current, or voltage.`,
        sendBackTo: "engineering",
      });
    }
    const ampacity = independentAmpacity(line);
    if (ampacity + 0.05 < line.designCurrentA) {
      findings.push({
        id: `ampacity-${line.lineIndex}`,
        severity: "fail",
        message: `Independent ampacity ${ampacity} A is below design current ${line.designCurrentA} A.`,
        sendBackTo: "engineering",
      });
    }
    const drop = independentDropPct(line);
    if (drop > line.maxVoltDropPct + 0.15) {
      findings.push({
        id: `drop-${line.lineIndex}`,
        severity: "fail",
        message: `Independent voltage drop ${drop}% exceeds the ${line.maxVoltDropPct}% limit.`,
        sendBackTo: "engineering",
      });
    }
    const catalog = catalogBySku(line.sku);
    if (!catalog || catalog.crossSectionMm2 !== line.selectedCrossSectionMm2 || catalog.cores !== line.cores) {
      findings.push({
        id: `sku-${line.lineIndex}`,
        severity: "fail",
        message: `SKU ${line.sku} does not match the engineered construction.`,
        sendBackTo: "engineering",
      });
    }
    const source = input.intake.lines[line.lineIndex];
    if (source?.lengthM != null && !groundedLengthM(input.sourceText, source.lengthM) && !textHasNumber(input.sourceText, source.lengthM)) {
      findings.push({
        id: `source-length-${line.lineIndex}`,
        severity: "fail",
        message: `Extracted length ${source.lengthM} m is not grounded in the source RFQ.`,
        sendBackTo: "intake",
      });
    }
    if (source?.cores != null && !groundedCores(input.sourceText, source.cores) && !textHasNumber(input.sourceText, source.cores)) {
      findings.push({
        id: `source-cores-${line.lineIndex}`,
        severity: "fail",
        message: `Extracted core count ${source.cores} is not grounded in the source RFQ.`,
        sendBackTo: "intake",
      });
    }
    if (source?.loadA != null && !groundedPlain(input.sourceText, source.loadA) && !textHasNumber(input.sourceText, source.loadA)) {
      findings.push({
        id: `source-load-${line.lineIndex}`,
        severity: "fail",
        message: `Extracted current ${source.loadA} A is not grounded in the source RFQ.`,
        sendBackTo: "intake",
      });
    }
    if (source?.loadKw != null && source.loadA == null && !groundedPlain(input.sourceText, source.loadKw) && !textHasNumber(input.sourceText, source.loadKw)) {
      findings.push({
        id: `source-kw-${line.lineIndex}`,
        severity: "fail",
        message: `Extracted power ${source.loadKw} kW is not grounded in the source RFQ.`,
        sendBackTo: "intake",
      });
    }
  }

  if (input.schedule.leadTimeDays <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(input.schedule.promiseDate)) {
    findings.push({
      id: "lead-sanity",
      severity: "fail",
      message: "Lead time or promise date is not physically usable.",
      sendBackTo: "scheduling",
    });
  }

  const recomputedMaterial = money(input.engineering.reduce((sum, line) => {
    const item = catalogBySku(line.sku);
    return sum + (item ? item.pricePerMetreGbp * line.lengthM : 0);
  }, 0));
  const metres = input.engineering.reduce((sum, line) => sum + line.lengthM, 0);
  const recomputedConversion = money(metres * MANUFACTURER.conversionPerMetreGbp);
  const recomputedMargin = money((recomputedMaterial + recomputedConversion) * MANUFACTURER.marginRate);
  const recomputedTotal = money(recomputedMaterial + recomputedConversion + recomputedMargin);

  if (findings.every((finding) => finding.severity !== "fail")) {
    findings.push({
      id: "audit-pass",
      severity: "info",
      message: "Independent auditor checked sums, margin bounds, physical limits, and source-text evidence. All figures held.",
    });
  }

  return {
    passed: findings.every((finding) => finding.severity !== "fail"),
    findings,
    recomputedTotalGbp: recomputedTotal,
    recomputedLeadTimeDays: input.schedule.leadTimeDays,
    corrected,
  };
}
