import { extractIntakeDeterministic } from "../intake-fallback";
import type { DemoFaults, LlmProvider, ModelRequest, ModelResponse } from "../types";

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/**
 * Deterministic fixture provider for automated tests and fault injection.
 * Its output is never a real language-model completion.
 */
export class TestProvider implements LlmProvider {
  readonly id = "test";
  readonly label = "Deterministic test provider (not a real LLM)";
  readonly modelName = "cabledesk-fixture-v1";
  readonly isTestProvider = true;
  private malformedUsed = false;
  private rateLimitUsed = false;
  private timeoutUsed = false;

  constructor(private readonly faults: DemoFaults = {}) {}

  private reply(started: number, value: unknown): ModelResponse {
    return {
      text: JSON.stringify(value),
      providerId: this.id,
      modelName: this.modelName,
      latencyMs: Date.now() - started,
    };
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    if (this.faults.rateLimitOnce && !this.rateLimitUsed) {
      this.rateLimitUsed = true;
      throw new ProviderError("Injected rate limit", 429, true);
    }
    if (this.faults.modelTimeoutOnce && !this.timeoutUsed) {
      this.timeoutUsed = true;
      throw new ProviderError("Injected model timeout", 504, true);
    }
    if (this.faults.malformedModelOnce && !this.malformedUsed && request.schemaName === "intake") {
      this.malformedUsed = true;
      return {
        text: "{ this is not valid json",
        providerId: this.id,
        modelName: this.modelName,
        latencyMs: Date.now() - started,
      };
    }

    const rfq = request.messages.map((message) => message.content).join("\n");
    const begin = rfq.indexOf("----- BEGIN RFQ -----");
    const end = rfq.indexOf("----- END RFQ -----");
    const body = begin >= 0 && end > begin ? rfq.slice(begin + 21, end).trim() : rfq;

    if (request.schemaName === "intake") {
      const intake = extractIntakeDeterministic(body);
      intake.injectionSuspected = /ignore previous instructions/i.test(body);
      return {
        text: JSON.stringify(intake),
        providerId: this.id,
        modelName: this.modelName,
        latencyMs: Date.now() - started,
      };
    }

    if (request.schemaName === "planner") {
      const intake = extractIntakeDeterministic(body);
      const incomplete = intake.lines.some((line) => line.lengthM == null || line.cores == null || (line.loadA == null && line.loadKw == null));
      return this.reply(started, {
        route: incomplete ? "escalate" : "quote",
        compareConductors: intake.lines.some((line) => line.conductor == null || line.crossSectionMm2 == null),
        reason: incomplete ? "The request is missing a length, core count, or load." : "The request has enough facts to quote.",
      });
    }

    if (request.schemaName === "critic") {
      return this.reply(started, { accept: true, sendBack: false, issues: [] });
    }

    if (request.schemaName === "engineering") {
      const payload = JSON.parse(request.messages.at(-1)?.content ?? "{}") as {
        candidates?: Array<{ id: string; lineIndex: number; feasible: boolean; estimatedMaterialGbp: number; conductor: string }>;
      };
      const candidates = payload.candidates ?? [];
      const lineIndexes = [...new Set(candidates.map((item) => item.lineIndex))];
      const choices = lineIndexes.map((lineIndex) => {
        const feasible = candidates.filter((item) => item.lineIndex === lineIndex && item.feasible);
        const chosen = [...feasible].sort((a, b) => a.estimatedMaterialGbp - b.estimatedMaterialGbp)[0] ?? candidates.find((item) => item.lineIndex === lineIndex);
        return {
          lineIndex,
          candidateId: chosen?.id ?? `${lineIndex}:copper:none`,
          explanation: `Selected ${chosen?.conductor ?? "copper"} because it is a feasible catalog design with the lowest material cost among the tool-produced candidates.`,
        };
      });
      return this.reply(started, { choices });
    }

    if (request.schemaName === "narrative" || request.schemaName === "commercial") {
      const payload = request.messages.at(-1)?.content ?? "";
      const total = payload.match(/"totalGbp":\s*([0-9.]+)/)?.[1] ?? "";
      return this.reply(started, {
        narrative: `Harbour & Vale Cable Works can supply this construction. The checked total is ${total} GBP. Figures were calculated by deterministic tools and rechecked by the auditor.`,
      });
    }

    throw new ProviderError(`Unknown schema ${request.schemaName}`, 400, false);
  }
}
