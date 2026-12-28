import { MANUFACTURER, catalogBySku } from "../catalog";
import type { CostingResult, EngineeringLine } from "../types";
import { ToolError } from "./engineering";

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

export function costEngineering(lines: EngineeringLine[]): CostingResult {
  const bom = lines.map((line) => {
    const item = catalogBySku(line.sku);
    if (!item) throw new ToolError(`Catalog lookup failed for ${line.sku}.`, true);
    const quantityM = line.lengthM;
    const lineTotalGbp = money(item.pricePerMetreGbp * quantityM);
    return {
      sku: item.sku,
      description: `${item.family}, ${item.cores} core, ${item.crossSectionMm2} mm2`,
      quantityM,
      unitPriceGbp: item.pricePerMetreGbp,
      lineTotalGbp,
      copperKg: money(item.copperKgPerMetre * quantityM),
    };
  });

  const materialGbp = money(bom.reduce((sum, line) => sum + line.lineTotalGbp, 0));
  const metres = lines.reduce((sum, line) => sum + line.lengthM, 0);
  const conversionGbp = money(metres * MANUFACTURER.conversionPerMetreGbp);
  const marginGbp = money((materialGbp + conversionGbp) * MANUFACTURER.marginRate);
  const totalGbp = money(materialGbp + conversionGbp + marginGbp);

  return {
    lines: bom,
    materialGbp,
    conversionGbp,
    marginGbp,
    totalGbp,
    currency: "GBP",
  };
}
