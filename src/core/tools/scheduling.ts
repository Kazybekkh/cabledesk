import { catalogBySku } from "../catalog";
import type { EngineeringLine, ScheduleResult } from "../types";
import { ToolError } from "./engineering";

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function scheduleProduction(lines: EngineeringLine[], todayIso: string): ScheduleResult {
  let extrusionDays = 1;
  const notes: string[] = [];
  let queueDays = 3;

  for (const line of lines) {
    const item = catalogBySku(line.sku);
    if (!item) throw new ToolError(`Schedule lookup failed for ${line.sku}.`, true);
    const days = Math.max(1, Math.ceil(line.lengthM / item.extrusionMetresPerDay));
    extrusionDays = Math.max(extrusionDays, days);
    if (line.lengthM > item.stockMetres) {
      notes.push(`${item.sku} exceeds demo stock of ${item.stockMetres} m, so the line is extruded to order.`);
      queueDays = Math.max(queueDays, 5);
    } else {
      notes.push(`${item.sku} can be cut from demo stock.`);
      queueDays = Math.max(queueDays, 2);
    }
  }

  const leadTimeDays = queueDays + extrusionDays + 2;
  notes.push("Lead time includes queue, extrusion or cutting, and a two day test and pack allowance.");
  return {
    leadTimeDays,
    promiseDate: addDays(todayIso, leadTimeDays),
    queueDays,
    extrusionDays,
    notes,
  };
}
