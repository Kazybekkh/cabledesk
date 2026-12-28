export type Conductor = "copper" | "aluminium";
export type Insulation = "PVC" | "XLPE" | "LSZH";
export type Installation = "clipped" | "tray" | "duct";
export type Phases = 1 | 3;

export type RunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "approved"
  | "rejected"
  | "failed"
  | "blocked";

export type TraceKind =
  | "system"
  | "guard"
  | "agent"
  | "model"
  | "tool"
  | "retry"
  | "fallback"
  | "audit"
  | "approval";

export interface TraceEvent {
  id: string;
  seq: number;
  at: number;
  kind: TraceKind;
  agent: string;
  name: string;
  status: "start" | "ok" | "error" | "retry" | "info";
  detail: Record<string, unknown>;
  durationMs?: number;
}

export interface RfqLine {
  description: string;
  cores: number | null;
  crossSectionMm2: number | null;
  lengthM: number | null;
  voltageV: number | null;
  phases: Phases | null;
  loadKw: number | null;
  loadA: number | null;
  powerFactor: number | null;
  conductor: Conductor | null;
  insulation: Insulation | null;
  armoured: boolean | null;
  installation: Installation | null;
  ambientC: number | null;
  maxVoltDropPct: number | null;
}

export interface IntakeResult {
  customerName: string | null;
  projectRef: string | null;
  lines: RfqLine[];
  notes: string | null;
  ambiguities: string[];
  injectionSuspected: boolean;
}

export interface EngineeringLine {
  lineIndex: number;
  description: string;
  cores: number;
  lengthM: number;
  voltageV: number;
  phases: Phases;
  designCurrentA: number;
  conductor: Conductor;
  insulation: Insulation;
  armoured: boolean;
  installation: Installation;
  ambientC: number;
  selectedCrossSectionMm2: number;
  requestedCrossSectionMm2: number | null;
  ampacityA: number;
  resistanceOhmPerKm: number;
  voltDropV: number;
  voltDropPct: number;
  maxVoltDropPct: number;
  sku: string;
  checks: CheckResult[];
  assumptions: string[];
}

export interface CheckResult {
  id: string;
  label: string;
  pass: boolean;
  detail: string;
}

export interface BomLine {
  sku: string;
  description: string;
  quantityM: number;
  unitPriceGbp: number;
  lineTotalGbp: number;
  copperKg: number;
}

export interface CostingResult {
  lines: BomLine[];
  materialGbp: number;
  conversionGbp: number;
  marginGbp: number;
  totalGbp: number;
  currency: "GBP";
}

export interface ScheduleResult {
  leadTimeDays: number;
  promiseDate: string;
  queueDays: number;
  extrusionDays: number;
  notes: string[];
}

export interface AuditFinding {
  id: string;
  severity: "info" | "warn" | "fail";
  message: string;
  sendBackTo?: "engineering" | "costing" | "scheduling" | "intake";
}

export interface AuditResult {
  passed: boolean;
  findings: AuditFinding[];
  recomputedTotalGbp: number;
  recomputedLeadTimeDays: number;
}

export interface Quote {
  quoteNumber: string;
  manufacturer: string;
  customerName: string | null;
  projectRef: string | null;
  engineering: EngineeringLine[];
  costing: CostingResult;
  schedule: ScheduleResult;
  audit: AuditResult;
  approvalRequired: boolean;
  approvalReasons: string[];
  narrative: string;
  standardsNote: string;
}

export interface RunBudget {
  maxModelCalls: number;
  maxToolCalls: number;
  maxWallMs: number;
  modelCalls: number;
  toolCalls: number;
  startedAt: number;
}

export interface DemoFaults {
  toolFailureOnce?: boolean;
  malformedModelOnce?: boolean;
  rateLimitOnce?: boolean;
  modelTimeoutOnce?: boolean;
}

export interface RunState {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: RunStatus;
  rfqText: string;
  providerId: string;
  providerLabel: string;
  modelName: string;
  faults: DemoFaults;
  intake: IntakeResult | null;
  engineering: EngineeringLine[] | null;
  costing: CostingResult | null;
  schedule: ScheduleResult | null;
  audit: AuditResult | null;
  quote: Quote | null;
  approval: {
    required: boolean;
    decision: "approved" | "rejected" | null;
    note: string | null;
    decidedAt: number | null;
  };
  error: string | null;
  budget: RunBudget;
  trace: TraceEvent[];
  toolCache: Record<string, unknown>;
  circuit: {
    failures: number;
    openUntil: number;
  };
  stepAttempts: Record<string, number>;
}

export interface RunSummary {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: RunStatus;
  customerName: string | null;
  totalGbp: number | null;
  providerLabel: string;
  approvalRequired: boolean;
}

export interface ModelMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ModelRequest {
  messages: ModelMessage[];
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  idempotencyKey: string;
}

export interface ModelResponse {
  text: string;
  providerId: string;
  modelName: string;
  latencyMs: number;
}

export interface LlmProvider {
  id: string;
  label: string;
  modelName: string;
  isTestProvider: boolean;
  complete(request: ModelRequest): Promise<ModelResponse>;
}
