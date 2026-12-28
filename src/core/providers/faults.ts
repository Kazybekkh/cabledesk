import type { DemoFaults, LlmProvider, ModelRequest, ModelResponse } from "../types";
import { ProviderError } from "./test-provider";

/** Wraps any provider so demo and evaluation faults behave the same way. */
export class FaultInjectingProvider implements LlmProvider {
  readonly id: string;
  readonly label: string;
  readonly modelName: string;
  readonly isTestProvider: boolean;
  private malformedUsed = false;
  private rateLimitUsed = false;
  private timeoutUsed = false;

  constructor(
    private readonly inner: LlmProvider,
    private readonly faults: DemoFaults,
  ) {
    this.id = inner.id;
    this.label = inner.label;
    this.modelName = inner.modelName;
    this.isTestProvider = inner.isTestProvider;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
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
        latencyMs: 1,
      };
    }
    return this.inner.complete(request);
  }
}
