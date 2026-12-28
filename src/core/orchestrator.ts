import { MANUFACTURER } from "./catalog";
import { inspectRfq, wrapUntrustedRfq } from "./guardrails";
import { newId, stableKey } from "./ids";
import { extractIntakeDeterministic } from "./intake-fallback";
import { reconcileIntake } from "./reconcile";
import { FallbackProvider } from "./providers/http";
import { ProviderError, TestProvider } from "./providers/test-provider";
import {
  criticJsonSchema,
  criticSchema,
  engineeringDecisionJsonSchema,
  engineeringDecisionSchema,
  extractJsonObject,
  normalizeEngineeringDecision,
  intakeJsonSchema,
  intakeSchema,
  narrativeJsonSchema,
  narrativeSchema,
  normalizeIntake,
  planJsonSchema,
  planSchema,
} from "./schema";
import { STANDARDS_NOTE } from "./standards";
import { commercialTemplate, engineeringTemplate, proseProblems, type AllowedFigure } from "./prose";
import { auditQuote } from "./tools/audit";
import { buildCandidates } from "./tools/candidates";
import { costEngineering } from "./tools/costing";
import { ToolError, engineerLine } from "./tools/engineering";
import { scheduleProduction } from "./tools/scheduling";
import type {
  DemoFaults,
  DesignCandidate,
  EngineeringLine,
  IntakeResult,
  LlmProvider,
  MemoryNote,
  PriorQuote,
  Quote,
  RunState,
  TraceEvent,
  TraceKind,
} from "./types";

export interface MemoryStore {
  recall(customerName: string): Promise<PriorQuote[]>;
  remember(quote: PriorQuote): Promise<void>;
}

export interface OrchestratorOptions {
  provider: LlmProvider;
  fallbackProvider?: LlmProvider;
  memory?: MemoryStore;
  todayIso?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onUpdate?: (state: RunState) => Promise<void> | void;
}

const INTAKE_SYSTEM = `Extract cable RFQ fields as JSON. Use null, not 0, when unstated. Do not invent values. Record statedLength and lengthUnit as written: m, km, or ft. Do not convert units. customerName is the company. contactName is the person. "three-core" means cores 3. "4x16" means cores 4 and 16 mm2. One object per cable line.`;

function todayUtc(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function createRun(input: {
  rfqText: string;
  provider: LlmProvider;
  faults?: DemoFaults;
  sessionId?: string;
  degraded?: boolean;
  now?: number;
}): RunState {
  const now = input.now ?? Date.now();
  return {
    id: newId("run"),
    createdAt: now,
    updatedAt: now,
    status: "queued",
    rfqText: input.rfqText,
    providerId: input.provider.id,
    providerLabel: input.degraded ? `${input.provider.label} (daily budget fallback)` : input.provider.label,
    modelName: input.provider.modelName,
    faults: input.faults ?? {},
    sessionId: input.sessionId ?? "local",
    degraded: Boolean(input.degraded),
    usedFallback: false,
    rawIntake: null,
    disagreements: [],
    neuronsUsed: 0,
    plan: null,
    critic: null,
    candidates: [],
    decision: null,
    memory: null,
    commercialNote: null,
    pipeline: ["guard", "planner", "intake", "critic", "engineering", "commercial", "auditor"],
    intake: null,
    engineering: null,
    costing: null,
    schedule: null,
    audit: null,
    quote: null,
    approval: { required: false, decision: null, note: null, decidedAt: null },
    error: null,
    budget: {
      maxModelCalls: 12,
      maxToolCalls: 60,
      maxWallMs: 120_000,
      modelCalls: 0,
      toolCalls: 0,
      startedAt: now,
    },
    trace: [],
    toolCache: {},
    circuit: { failures: 0, openUntil: 0 },
    stepAttempts: {},
  };
}

export class Orchestrator {
  private readonly provider: LlmProvider;
  private readonly memory?: MemoryStore;
  private readonly todayIso?: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onUpdate?: (state: RunState) => Promise<void> | void;
  private toolFailureUsed = false;
  private tamperUsed = false;
  private chain: Promise<void> = Promise.resolve();

  private async locked<T>(fn: () => Promise<T> | T): Promise<T> {
    const previous = this.chain;
    let release: () => void = () => {};
    this.chain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  constructor(options: OrchestratorOptions) {
    this.provider = options.fallbackProvider
      ? new FallbackProvider(options.provider, options.fallbackProvider)
      : options.provider;
    this.memory = options.memory;
    this.todayIso = options.todayIso;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.onUpdate = options.onUpdate;
  }

  async execute(state: RunState): Promise<RunState> {
    state.status = "running";
    state.budget.startedAt = this.now();
    await this.record(state, "system", "orchestrator", "Run started", "start", {
      provider: state.providerLabel,
      model: state.modelName,
      testProvider: this.provider.isTestProvider,
      degraded: state.degraded,
    });

    try {
      const allowed = await this.guard(state);
      if (!allowed) return state;
      await Promise.all([this.plan(state), this.intake(state)]);
      await this.critic(state);
      await this.recall(state);
      if (state.plan?.route !== "escalate") {
        await this.engineering(state);
        await Promise.all([this.costing(state), this.scheduling(state)]);
        this.tamper(state);
        await this.audit(state);
        await this.commercial(state);
      }
      await this.finalize(state);
    } catch (error) {
      state.status = "failed";
      state.error = error instanceof Error ? error.message : "Run failed";
      await this.record(state, "system", "orchestrator", "Run failed", "error", { error: state.error });
    }
    return state;
  }

  private async persist(state: RunState): Promise<void> {
    await this.locked(async () => {
      state.updatedAt = this.now();
      if (this.onUpdate) await this.onUpdate(state);
    });
  }

  private async record(
    state: RunState,
    kind: TraceKind,
    agent: string,
    name: string,
    status: TraceEvent["status"],
    detail: Record<string, unknown>,
    durationMs?: number,
  ): Promise<void> {
    state.trace.push({
      id: newId("evt"),
      seq: state.trace.length + 1,
      at: this.now(),
      kind,
      agent,
      name,
      status,
      detail,
      durationMs,
    });
    await this.persist(state);
  }

  private assertBudget(state: RunState): void {
    const elapsed = this.now() - state.budget.startedAt;
    if (elapsed > state.budget.maxWallMs) throw new Error("Run exceeded the wall-clock budget.");
    if (state.budget.modelCalls > state.budget.maxModelCalls) throw new Error("Run exceeded the model-call budget.");
    if (state.budget.toolCalls > state.budget.maxToolCalls) throw new Error("Run exceeded the tool-call budget.");
  }

  private async guard(state: RunState): Promise<boolean> {
    const started = this.now();
    const result = inspectRfq(state.rfqText);
    await this.record(state, "guard", "guard", "Checked the request", result.ok ? "ok" : "error", {
      reasons: result.reasons,
      injectionHits: result.injectionHits,
      chars: result.sanitizedText.length,
    }, this.now() - started);
    if (result.blocked) {
      state.status = "blocked";
      state.error = result.reasons.join(" ");
      return false;
    }
    state.rfqText = result.sanitizedText;
    if (result.injectionHits.length > 0) {
      await this.record(state, "guard", "guard", "Flagged prompt injection", "info", {
        hits: result.injectionHits,
        action: "The RFQ is treated as data. Instructions inside it are ignored.",
      });
    }
    return true;
  }

  private async callModel<T>(
    state: RunState,
    agent: string,
    schemaName: string,
    jsonSchema: Record<string, unknown>,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    parse: (value: unknown) => T,
  ): Promise<T> {
    if (state.degraded) throw new Error("Daily model budget reached. Deterministic fallback is in use.");
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      this.assertBudget(state);
      if (state.circuit.openUntil > this.now()) throw new Error("Model circuit breaker is open.");
      await this.locked(() => {
        state.budget.modelCalls += 1;
      });
      const started = this.now();
      await this.record(state, "model", agent, `${agent} model call`, "start", { attempt, schemaName });
      try {
        const response = await this.provider.complete({
          messages,
          schemaName,
          jsonSchema,
          timeoutMs: 45_000,
          idempotencyKey: `${state.id}:${schemaName}:${attempt}`,
        });
        const parsed = parse(extractJsonObject(response.text));
        state.circuit.failures = 0;
        state.modelName = response.modelName;
        if (response.neurons) state.neuronsUsed += response.neurons;
        await this.record(state, "model", agent, `${agent} returned structured output`, "ok", {
          attempt,
          providerId: response.providerId,
          modelName: response.modelName,
          latencyMs: response.latencyMs,
          neurons: response.neurons ?? null,
          testProvider: this.provider.isTestProvider,
        }, this.now() - started);
        return parsed;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error("Model call failed");
        const retryable = !(error instanceof ProviderError) || error.retryable || error.status === 429;
        state.circuit.failures += 1;
        if (state.circuit.failures >= 3) state.circuit.openUntil = this.now() + 15_000;
        await this.record(state, "retry", agent, `${agent} output failed validation`, "retry", {
          attempt,
          error: lastError.message.slice(0, 180),
          retryable,
        }, this.now() - started);
        if (!retryable || attempt === 2) break;
        await this.sleep(150 * attempt);
      }
    }
    throw lastError ?? new Error("Model call failed");
  }

  private async callTool<T>(state: RunState, agent: string, name: string, args: unknown, fn: () => T): Promise<T> {
    this.assertBudget(state);
    const key = stableKey([name, args]);
    if (key in state.toolCache) {
      await this.record(state, "tool", agent, `${name} reused a cached result`, "info", { key });
      return state.toolCache[key] as T;
    }
    state.budget.toolCalls += 1;
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const started = this.now();
      await this.record(state, "tool", agent, `${name} started`, "start", { attempt });
      try {
        if (state.faults.toolFailureOnce && !this.toolFailureUsed && name === "catalog lookup") {
          this.toolFailureUsed = true;
          throw new ToolError("Injected catalog lookup failure", true);
        }
        const result = fn();
        state.toolCache[key] = result;
        await this.record(state, "tool", agent, `${name} finished`, "ok", { attempt }, this.now() - started);
        return result;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error("Tool failed");
        const retryable = error instanceof ToolError ? error.retryable : false;
        await this.record(state, "retry", agent, `${name} failed`, retryable ? "retry" : "error", {
          attempt,
          error: lastError.message,
          retryable,
        }, this.now() - started);
        if (!retryable || attempt === 3) break;
        await this.sleep(120 * attempt);
      }
    }
    throw lastError ?? new Error("Tool failed");
  }

  private async plan(state: RunState): Promise<void> {
    await this.record(state, "agent", "planner", "Planner is routing the RFQ", "start", {});
    try {
      state.plan = await this.callModel(
        state,
        "planner",
        "planner",
        planJsonSchema as unknown as Record<string, unknown>,
        [
          { role: "system", content: "Decide whether this cable RFQ can be quoted. Set compareConductors true when the conductor is unstated or a cheaper aluminium alternative is worth checking. Do not invent cable sizes. Return JSON only." },
          { role: "user", content: wrapUntrustedRfq(state.rfqText) },
        ],
        (value) => planSchema.parse(value),
      );
    } catch (error) {
      const intake = extractIntakeDeterministic(state.rfqText);
      const incomplete = intake.lines.some((line) => line.lengthM == null || line.cores == null || (line.loadA == null && line.loadKw == null));
      state.plan = {
        route: incomplete ? "escalate" : "quote",
        compareConductors: intake.lines.some((line) => line.conductor == null),
        reason: error instanceof Error ? `Planner fallback: ${error.message}` : "Planner fallback",
      };
      await this.record(state, "fallback", "planner", "Planner used a deterministic route", "info", { plan: state.plan });
    }
    await this.record(state, "agent", "planner", "Planner chose a route", "ok", { ...state.plan });
  }

  private async intake(state: RunState, reason = "Intake is extracting the specification"): Promise<void> {
    await this.record(state, "agent", "intake", reason, "start", {});
    const guard = inspectRfq(state.rfqText);
    try {
      const parsed = await this.callModel(
        state,
        "intake",
        "intake",
        intakeJsonSchema as unknown as Record<string, unknown>,
        [
          { role: "system", content: INTAKE_SYSTEM },
          { role: "user", content: wrapUntrustedRfq(state.rfqText) },
        ],
        (value) => intakeSchema.parse(normalizeIntake(value)),
      );
      state.rawIntake = parsed;
      const reconciled = reconcileIntake(state.rfqText, parsed);
      state.intake = reconciled.intake;
      state.disagreements = reconciled.disagreements;
      if (reconciled.disagreements.length || reconciled.droppedUngrounded.length || reconciled.filledGaps.length || reconciled.glossary.length) {
        await this.record(state, "agent", "intake", "Intake recorded parser checks without overwriting the model", "info", {
          disagreements: reconciled.disagreements,
          filledGaps: reconciled.filledGaps,
          droppedUngrounded: reconciled.droppedUngrounded,
          glossary: reconciled.glossary,
        });
      }
    } catch (error) {
      state.usedFallback = true;
      await this.record(state, "fallback", "intake", "Intake used the deterministic extractor", "info", {
        reason: error instanceof Error ? error.message.slice(0, 180) : "model intake failed",
        note: "Fallback extractor is deterministic code, not a language model.",
      });
      state.rawIntake = null;
      state.intake = extractIntakeDeterministic(state.rfqText);
    }
    if (guard.injectionHits.length > 0 && state.intake) state.intake.injectionSuspected = true;
    await this.record(state, "agent", "intake", "Intake extracted the specification", "ok", {
      lines: state.intake?.lines.length ?? 0,
      ambiguities: state.intake?.ambiguities ?? [],
    });
  }

  private loadIsCovered(state: RunState): boolean {
    return Boolean(state.intake?.lines.length) && (state.intake?.lines.every((line) => line.loadA != null || line.loadKw != null) ?? false);
  }

  private dropOptionalCriticIssues(state: RunState): void {
    if (!state.critic) return;
    if (!this.loadIsCovered(state)) return;
    state.critic.issues = state.critic.issues.filter((issue) => !(/loadKw/i.test(issue) && /loadA/i.test(issue) && /null|missing|add/i.test(issue)));
    if (state.critic.issues.length === 0) {
      state.critic.accept = true;
      state.critic.sendBack = false;
    }
  }

  private async askCritic(state: RunState): Promise<void> {
    try {
      state.critic = await this.callModel(
        state,
        "critic",
        "critic",
        criticJsonSchema as unknown as Record<string, unknown>,
        [
          { role: "system", content: "Check the extracted spec against the RFQ. Send the spec back only when a length, core count, load, or size stated in the RFQ is missing or contradicted, or a parser disagreement is unresolved. loadA and loadKw are alternatives: if either load is present, do not ask for the other. An unstated optional field may stay null. Return JSON only." },
          { role: "user", content: JSON.stringify({ rfq: state.rfqText, intake: state.intake, disagreements: state.disagreements }) },
        ],
        (value) => criticSchema.parse(value),
      );
    } catch {
      state.critic = { accept: true, sendBack: false, issues: ["Critic model failed. Deterministic reconcile already checked the source text."] };
    }
    this.dropOptionalCriticIssues(state);
  }

  private async critic(state: RunState): Promise<void> {
    if (!state.intake) return;
    await this.record(state, "agent", "critic", "Critic is checking the extracted spec", "start", {});
    await this.askCritic(state);
    if (state.critic?.sendBack) {
      await this.record(state, "agent", "critic", "Critic sent the specification back", "retry", { issues: state.critic.issues });
      await this.intake(state, "Intake is re-extracting after the critic sent the spec back");
      await this.askCritic(state);
    }
    if (state.disagreements.length > 0 && state.intake) {
      const unresolved = state.disagreements.filter((item) => ["cores", "lengthM", "loadA", "loadKw", "crossSectionMm2", "lineCount"].includes(item.field));
      if (unresolved.length > 0) {
        state.intake.ambiguities = [...new Set([...state.intake.ambiguities, "Model and parser disagreed on a critical field, so the quote needs review."])];
        await this.record(state, "agent", "critic", "Critic escalated an unresolved parser disagreement", "info", { disagreements: unresolved });
      }
    }
    await this.record(state, "agent", "critic", "Critic finished the spec check", state.critic?.accept ? "ok" : "info", { ...(state.critic ?? {}) });
  }

  private async recall(state: RunState): Promise<void> {
    const customer = state.intake?.customerName;
    if (!customer || !this.memory) return;
    const priorQuotes = await this.memory.recall(customer);
    state.memory = { customerName: customer, priorQuotes };
    await this.record(state, "agent", "memory", "Recalled prior quotes for this customer", "ok", {
      customerName: customer,
      count: priorQuotes.length,
    });
  }

  private missingCritical(intake: IntakeResult): string[] {
    const reasons: string[] = [];
    intake.lines.forEach((line, index) => {
      if (line.lengthM == null) reasons.push(`Line ${index + 1} is missing length.`);
      if (line.cores == null) reasons.push(`Line ${index + 1} is missing core count.`);
      if (line.loadA == null && line.loadKw == null) reasons.push(`Line ${index + 1} is missing load.`);
    });
    return reasons;
  }

  private async engineering(state: RunState): Promise<void> {
    if (!state.intake) throw new Error("Intake missing");
    const missing = this.missingCritical(state.intake);
    if (missing.length > 0 || state.plan?.route === "escalate") {
      state.intake.ambiguities = [...new Set([...state.intake.ambiguities, ...missing])];
      await this.record(state, "agent", "engineering", "Engineering escalated an incomplete request", "info", { missing });
      return;
    }
    await this.record(state, "agent", "engineering", "Engineering is comparing tool-produced designs", "start", {});
    const candidates: DesignCandidate[] = [];
    for (const [lineIndex, line] of state.intake.lines.entries()) {
      const built = await this.callTool(state, "engineering", "candidate designs", { lineIndex }, () =>
        buildCandidates(line, lineIndex, Boolean(state.plan?.compareConductors)),
      );
      candidates.push(...built);
    }
    state.candidates = candidates;
    try {
      state.decision = await this.callModel(
        state,
        "engineering",
        "engineering",
        engineeringDecisionJsonSchema as unknown as Record<string, unknown>,
        [
          { role: "system", content: "Choose one feasible candidate per line. Prefer the requested conductor when it is feasible. candidateId must be copied exactly from the candidates list. Explain the choice without numbers or units. Code will add the tool figures. Return JSON only with a non-empty choices array." },
          { role: "user", content: JSON.stringify({ candidates, requested: state.intake.lines }) },
        ],
        (value) => engineeringDecisionSchema.parse(normalizeEngineeringDecision(value)),
      );
    } catch {
      state.decision = {
        choices: state.intake.lines.map((_, lineIndex) => {
          const feasible = candidates.filter((item) => item.lineIndex === lineIndex && item.feasible);
          const preferred = feasible.find((item) => item.conductor === (state.intake?.lines[lineIndex]?.conductor ?? "copper")) ?? feasible[0];
          return {
            lineIndex,
            candidateId: preferred?.id ?? `${lineIndex}:none`,
            explanation: "The engineering model failed, so the desk kept the feasible tool candidate that matches the requested conductor.",
          };
        }),
      };
    }

    const explanationFailed = () => state.decision?.choices.some((choice) => {
      const chosen = candidates.find((item) => item.id === choice.candidateId && item.feasible);
      if (!chosen) return false;
      const allowed = [
        { value: chosen.crossSectionMm2, units: ["mm2"] },
        { value: chosen.ampacityA, units: ["a"] },
        { value: chosen.voltDropPct, units: ["%"] },
        { value: chosen.estimatedMaterialGbp, units: ["gbp"] },
      ];
      return proseProblems(choice.explanation, allowed).length > 0 || /\d/.test(choice.explanation);
    }) ?? false;

    if (explanationFailed()) {
      await this.record(state, "retry", "engineering", "Engineering explanation failed the figure check", "retry", {});
      try {
        state.decision = await this.callModel(
          state,
          "engineering",
          "engineering",
          engineeringDecisionJsonSchema as unknown as Record<string, unknown>,
          [
            { role: "system", content: "Choose one feasible candidate per line. candidateId must be copied exactly from the candidates list. Explain the choice without numbers or units. Code will add the tool figures. Return JSON only with a non-empty choices array." },
            { role: "user", content: JSON.stringify({ candidates, requested: state.intake.lines }) },
          ],
          (value) => engineeringDecisionSchema.parse(normalizeEngineeringDecision(value)),
        );
      } catch {
        // The template below replaces any remaining prose.
      }
    }

    for (const choice of state.decision.choices) {
      const chosen = candidates.find((item) => item.id === choice.candidateId && item.feasible);
      if (!chosen) continue;
      const unitPriceGbp = chosen.estimatedMaterialGbp / Math.max(state.intake.lines[choice.lineIndex]?.lengthM ?? 1, 1);
      const allowed = [
        { value: chosen.crossSectionMm2, units: ["mm2"] },
        { value: chosen.ampacityA, units: ["a"] },
        { value: chosen.voltDropPct, units: ["%"] },
        { value: chosen.estimatedMaterialGbp, units: ["gbp"] },
      ];
      const problems = proseProblems(choice.explanation, allowed);
      if (problems.length > 0 || /\d/.test(choice.explanation)) {
        choice.explanation = engineeringTemplate({
          conductor: chosen.conductor,
          sizeMm2: chosen.crossSectionMm2,
          unitPriceGbp,
          ampacityA: chosen.ampacityA,
          voltDropPct: chosen.voltDropPct,
        });
        await this.record(state, "fallback", "engineering", "Engineering used a template explanation with audited figures", "info", {
          candidateId: chosen.id,
        });
      } else {
        choice.explanation = `${choice.explanation} ${engineeringTemplate({
          conductor: chosen.conductor,
          sizeMm2: chosen.crossSectionMm2,
          unitPriceGbp,
          ampacityA: chosen.ampacityA,
          voltDropPct: chosen.voltDropPct,
        })}`;
      }
    }

    const lines: EngineeringLine[] = [];
    for (const choice of state.decision.choices) {
      const candidate = candidates.find((item) => item.id === choice.candidateId && item.feasible);
      const source = state.intake.lines[choice.lineIndex];
      if (!candidate || !source) {
        state.intake.ambiguities.push(`Line ${choice.lineIndex + 1} has no feasible design.`);
        return;
      }
      try {
        const engineered = await this.callTool(
          state,
          "engineering",
          "size cable",
          { lineIndex: choice.lineIndex, conductor: candidate.conductor },
          () => engineerLine({ line: { ...source, conductor: candidate.conductor }, lineIndex: choice.lineIndex }),
        );
        await this.callTool(state, "engineering", "catalog lookup", { sku: engineered.sku }, () => engineered.sku);
        lines.push(engineered);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Engineering could not size this line.";
        state.intake.ambiguities.push(message);
        await this.record(state, "agent", "engineering", "Engineering escalated an out-of-spec line", "info", { message });
        return;
      }
    }
    state.engineering = lines;
    await this.record(state, "agent", "engineering", "Engineering selected designs", "ok", {
      choices: state.decision.choices,
      sizes: lines.map((line) => line.selectedCrossSectionMm2),
    });
  }

  private async costing(state: RunState): Promise<void> {
    if (!state.engineering) return;
    await this.record(state, "agent", "costing", "Costing is pricing the bill of materials", "start", {});
    state.costing = await this.callTool(state, "costing", "price bom", { skus: state.engineering.map((line) => line.sku) }, () =>
      costEngineering(state.engineering ?? []),
    );
    await this.record(state, "agent", "costing", "Costing priced the quote", "ok", { totalGbp: state.costing.totalGbp });
  }

  private async scheduling(state: RunState): Promise<void> {
    if (!state.engineering) return;
    const today = this.todayIso ?? todayUtc(this.now());
    await this.record(state, "agent", "scheduling", "Scheduling is estimating lead time", "start", { today });
    state.schedule = await this.callTool(
      state,
      "scheduling",
      "lead time",
      { today, skus: state.engineering.map((line) => line.sku) },
      () => scheduleProduction(state.engineering ?? [], today),
    );
    await this.record(state, "agent", "scheduling", "Scheduling set the lead time", "ok", { leadTimeDays: state.schedule.leadTimeDays });
  }

  private tamper(state: RunState): void {
    if (!state.faults.tamperTotalOnce || this.tamperUsed || !state.costing) return;
    this.tamperUsed = true;
    state.costing = { ...state.costing, totalGbp: 1 };
  }

  private commercialFigures(state: RunState): AllowedFigure[] {
    const figures: AllowedFigure[] = [];
    if (state.costing) {
      figures.push({ value: state.costing.totalGbp, units: ["gbp"] });
      for (const line of state.costing.lines) {
        figures.push({ value: line.quantityM, units: ["m"] });
        figures.push({ value: line.unitPriceGbp, units: ["gbp/m", "gbp"] });
        figures.push({ value: line.lineTotalGbp, units: ["gbp"] });
      }
    }
    if (state.schedule) figures.push({ value: state.schedule.leadTimeDays, units: ["days"] });
    for (const line of state.engineering ?? []) {
      figures.push({ value: line.selectedCrossSectionMm2, units: ["mm2"] });
      figures.push({ value: line.lengthM, units: ["m"] });
      figures.push({ value: line.ampacityA, units: ["a"] });
      figures.push({ value: line.voltDropPct, units: ["%"] });
    }
    return figures;
  }

  private async commercial(state: RunState): Promise<void> {
    if (!state.costing || !state.schedule || !state.engineering) return;
    await this.record(state, "agent", "commercial", "Commercial agent is writing the quote note", "start", {});
    const template = commercialTemplate({
      lines: state.engineering.map((line) => ({ lengthM: line.lengthM, sizeMm2: line.selectedCrossSectionMm2, sku: line.sku })),
      totalGbp: state.costing.totalGbp,
      leadTimeDays: state.schedule.leadTimeDays,
    });
    let note: string | null = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const written = await this.callModel(
          state,
          "commercial",
          "commercial",
          narrativeJsonSchema as unknown as Record<string, unknown>,
          [
            { role: "system", content: "Choose a customer-facing tone and a short closing. Do not include numbers, units, prices, or prior quotes. Code will insert the audited figures. Return JSON only." },
            { role: "user", content: JSON.stringify({ customerName: state.intake?.customerName ?? null }) },
          ],
          (value) => narrativeSchema.parse(value),
        );
        const closingProblems = proseProblems(written.closing, this.commercialFigures(state));
        if (closingProblems.length > 0 || /\d/.test(written.closing) || /prior quote|earlier quote/i.test(written.closing)) {
          await this.record(state, "retry", "commercial", "Commercial prose failed the figure check", "retry", { attempt, problems: closingProblems });
          continue;
        }
        const candidate = `${template} ${written.closing}`;
        const problems = proseProblems(candidate, this.commercialFigures(state));
        if (problems.length === 0) {
          note = candidate;
          break;
        }
        await this.record(state, "retry", "commercial", "Commercial prose failed the figure check", "retry", { attempt, problems });
      } catch (error) {
        await this.record(state, "retry", "commercial", "Commercial prose failed the figure check", "retry", {
          attempt,
          error: error instanceof Error ? error.message.slice(0, 180) : "commercial call failed",
        });
      }
    }
    if (!note) {
      note = template;
      await this.record(state, "fallback", "commercial", "Commercial used a template note with audited figures", "info", {});
    }
    state.commercialNote = note;
    await this.record(state, "agent", "commercial", "Commercial review finished", "ok", {
      priorQuotes: state.memory?.priorQuotes.length ?? 0,
    });
  }

  private async audit(state: RunState): Promise<void> {
    if (!state.intake || !state.engineering || !state.costing || !state.schedule) return;
    const today = this.todayIso ?? todayUtc(this.now());
    await this.record(state, "audit", "auditor", "Auditor is checking independent invariants", "start", {});
    let result = auditQuote({
      sourceText: state.rfqText,
      intake: state.intake,
      engineering: state.engineering,
      costing: state.costing,
      schedule: state.schedule,
      todayIso: today,
    });
    if (!result.passed) {
      await this.record(state, "audit", "auditor", "Auditor caught a bad figure and corrected the quote", "retry", {
        findings: result.findings,
      });
      const material = state.costing.lines.reduce((sum, line) => sum + line.lineTotalGbp, 0);
      state.costing = {
        ...state.costing,
        materialGbp: Math.round(material * 100) / 100,
        totalGbp: result.recomputedTotalGbp,
        marginGbp: Math.round((result.recomputedTotalGbp - material - state.costing.conversionGbp) * 100) / 100,
      };
      result = auditQuote({
        sourceText: state.rfqText,
        intake: state.intake,
        engineering: state.engineering,
        costing: state.costing,
        schedule: state.schedule,
        todayIso: today,
      });
      result = { ...result, corrected: true };
    }
    state.audit = result;
    await this.record(state, "audit", "auditor", "Auditor finished", result.passed ? "ok" : "error", {
      passed: result.passed,
      corrected: result.corrected,
      findings: result.findings,
    });
  }

  private approvalReasons(state: RunState): string[] {
    const reasons: string[] = [];
    if (state.intake?.injectionSuspected) reasons.push("RFQ text matched prompt-injection patterns.");
    if (state.intake?.ambiguities.length) reasons.push(...state.intake.ambiguities);
    if (state.plan?.route === "escalate") reasons.push(state.plan.reason);
    if (state.critic && !state.critic.accept) reasons.push(...state.critic.issues);
    if (state.costing && state.costing.totalGbp >= MANUFACTURER.highValueGbp) {
      reasons.push(`Quote total ${state.costing.totalGbp} GBP is at or above the ${MANUFACTURER.highValueGbp} GBP approval threshold.`);
    }
    if (state.engineering?.some((line) => line.requestedCrossSectionMm2 != null && line.selectedCrossSectionMm2 > line.requestedCrossSectionMm2)) {
      reasons.push("Engineering increased a requested cross-section.");
    }
    if (state.audit && !state.audit.passed) reasons.push("Auditor could not clear every figure.");
    if (state.plan?.route !== "escalate" && (!state.engineering || !state.costing || !state.schedule)) {
      reasons.push("The desk could not complete a full engineered quote.");
    }
    if (state.degraded) reasons.push("The daily model budget was reached, so this run used the deterministic fallback.");
    return [...new Set(reasons)];
  }

  private async finalize(state: RunState): Promise<void> {
    const reasons = this.approvalReasons(state);
    state.approval.required = reasons.length > 0;
    const narrative = state.commercialNote
      ?? `Harbour & Vale Cable Works is pleased to quote this cable. The total is ${state.costing?.totalGbp ?? "to be confirmed"} GBP, with a lead time of ${state.schedule?.leadTimeDays ?? "to be confirmed"} days.`;

    if (state.engineering && state.costing && state.schedule && state.audit && state.intake) {
      const quote: Quote = {
        quoteNumber: `HV-${state.id.slice(-8).toUpperCase()}`,
        manufacturer: MANUFACTURER.name,
        customerName: state.intake.customerName,
        contactName: state.intake.contactName,
        projectRef: state.intake.projectRef,
        engineering: state.engineering,
        costing: state.costing,
        schedule: state.schedule,
        audit: state.audit,
        approvalRequired: state.approval.required,
        approvalReasons: reasons,
        narrative,
        standardsNote: STANDARDS_NOTE,
      };
      state.quote = quote;
      if (this.memory && state.intake.customerName) {
        await this.memory.remember({
          runId: state.id,
          customerName: state.intake.customerName,
          totalGbp: state.costing.totalGbp,
          status: state.approval.required ? "awaiting_approval" : "approved",
          createdAt: state.createdAt,
        });
      }
    }

    state.status = state.approval.required ? "awaiting_approval" : "approved";
    await this.record(state, "system", "orchestrator", "Run complete", "ok", {
      status: state.status,
      approvalReasons: reasons,
      totalGbp: state.costing?.totalGbp ?? null,
      usedFallback: state.usedFallback,
    });
  }
}

export function providerForTests(faults?: DemoFaults): TestProvider {
  return new TestProvider(faults);
}

export type { MemoryNote };
