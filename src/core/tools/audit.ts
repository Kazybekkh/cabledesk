import { costEngineering } from "./costing";
import { engineerLine } from "./engineering";
import { scheduleProduction } from "./scheduling";
import type { AuditResult, CostingResult, EngineeringLine, IntakeResult, ScheduleResult } from "../types";

export function auditQuote(input: {
  intake: IntakeResult;
  engineering: EngineeringLine[];
  costing: CostingResult;
  schedule: ScheduleResult;
  todayIso: string;
}): AuditResult {
  const findings: AuditResult["findings"] = [];
  const recomputedEngineering = input.intake.lines.map((line, lineIndex) => engineerLine({ line, lineIndex }));

  for (const expected of recomputedEngineering) {
    const actual = input.engineering.find((line) => line.lineIndex === expected.lineIndex);
    if (!actual) {
      findings.push({
        id: `missing-line-${expected.lineIndex}`,
        severity: "fail",
        message: `Engineering omitted line ${expected.lineIndex + 1}.`,
        sendBackTo: "engineering",
      });
      continue;
    }
    const fields: Array<keyof EngineeringLine> = [
      "sku",
      "selectedCrossSectionMm2",
      "designCurrentA",
      "ampacityA",
      "voltDropPct",
      "lengthM",
    ];
    for (const field of fields) {
      if (actual[field] !== expected[field]) {
        findings.push({
          id: `mismatch-${expected.lineIndex}-${String(field)}`,
          severity: "fail",
          message: `Line ${expected.lineIndex + 1} ${String(field)} was ${String(actual[field])}, auditor recomputed ${String(expected[field])}.`,
          sendBackTo: "engineering",
        });
      }
    }
    for (const check of actual.checks) {
      if (!check.pass) {
        findings.push({
          id: `check-${expected.lineIndex}-${check.id}`,
          severity: "fail",
          message: check.detail,
          sendBackTo: "engineering",
        });
      }
    }
  }

  const recomputedCost = costEngineering(recomputedEngineering);
  if (recomputedCost.totalGbp !== input.costing.totalGbp) {
    findings.push({
      id: "price-mismatch",
      severity: "fail",
      message: `Quoted total ${input.costing.totalGbp} GBP does not match auditor total ${recomputedCost.totalGbp} GBP.`,
      sendBackTo: "costing",
    });
  }

  const recomputedSchedule = scheduleProduction(recomputedEngineering, input.todayIso);
  if (recomputedSchedule.leadTimeDays !== input.schedule.leadTimeDays) {
    findings.push({
      id: "lead-mismatch",
      severity: "fail",
      message: `Quoted lead time ${input.schedule.leadTimeDays} days does not match auditor lead time ${recomputedSchedule.leadTimeDays} days.`,
      sendBackTo: "scheduling",
    });
  }

  if (findings.length === 0) {
    findings.push({
      id: "audit-pass",
      severity: "info",
      message: "Independent auditor recomputed sizing, price, and lead time. All figures matched.",
    });
  }

  return {
    passed: findings.every((finding) => finding.severity !== "fail"),
    findings,
    recomputedTotalGbp: recomputedCost.totalGbp,
    recomputedLeadTimeDays: recomputedSchedule.leadTimeDays,
  };
}
