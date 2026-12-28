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

    if (request.schemaName === "narrative") {
      return {
        text: JSON.stringify({
          narrative:
            "Harbour & Vale Cable Works can supply the engineered construction below. Figures were calculated by deterministic tools and rechecked by the auditor.",
        }),
        providerId: this.id,
        modelName: this.modelName,
        latencyMs: Date.now() - started,
      };
    }

    throw new ProviderError(`Unknown schema ${request.schemaName}`, 400, false);
  }
}
