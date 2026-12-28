import type { LlmProvider, ModelRequest, ModelResponse } from "../types";
import { ProviderError } from "./test-provider";

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new ProviderError("Model request timed out", 504, true);
    }
    throw new ProviderError(error instanceof Error ? error.message : "Model request failed", 502, true);
  } finally {
    clearTimeout(timer);
  }
}

function schemaInstruction(request: ModelRequest): string {
  return `Return only JSON that matches this schema named ${request.schemaName}: ${JSON.stringify(request.jsonSchema)}`;
}

export class OpenAiCompatProvider implements LlmProvider {
  readonly isTestProvider = false;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly modelName: string,
    private readonly baseUrl: string,
    private readonly apiKey?: string,
  ) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    const headers: Record<string, string> = {};
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const response = await postJson(
      `${this.baseUrl.replace(/\/$/, "")}/chat/completions`,
      headers,
      {
        model: this.modelName,
        temperature: 0,
        messages: [
          ...request.messages,
          { role: "system", content: schemaInstruction(request) },
        ],
        response_format: { type: "json_object" },
      },
      request.timeoutMs,
    );
    if (response.status === 429) throw new ProviderError("Model rate limited", 429, true);
    if (!response.ok) {
      throw new ProviderError(`Model HTTP ${response.status}`, response.status, response.status >= 500);
    }
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = payload.choices?.[0]?.message?.content;
    if (!text) throw new ProviderError("Model returned an empty completion", 502, true);
    return { text, providerId: this.id, modelName: this.modelName, latencyMs: Date.now() - started };
  }
}

export class WorkersAiRestProvider implements LlmProvider {
  readonly id = "workers-ai-rest";
  readonly label = "Cloudflare Workers AI REST";
  readonly isTestProvider = false;

  constructor(
    readonly modelName: string,
    private readonly accountId: string,
    private readonly apiToken: string,
  ) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    const response = await postJson(
      `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.modelName}`,
      { authorization: `Bearer ${this.apiToken}` },
      {
        messages: request.messages,
        response_format: { type: "json_schema", json_schema: request.jsonSchema },
      },
      request.timeoutMs,
    );
    if (response.status === 429) throw new ProviderError("Workers AI rate limited", 429, true);
    if (!response.ok) throw new ProviderError(`Workers AI HTTP ${response.status}`, response.status, response.status >= 500);
    const payload = (await response.json()) as { result?: { response?: unknown } };
    const raw = payload.result?.response;
    const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? {});
    return { text, providerId: this.id, modelName: this.modelName, latencyMs: Date.now() - started };
  }
}

export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export class WorkersAiBindingProvider implements LlmProvider {
  readonly id = "workers-ai";
  readonly label = "Cloudflare Workers AI";
  readonly isTestProvider = false;

  constructor(
    readonly modelName: string,
    private readonly ai: WorkersAiBinding,
  ) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    try {
      const result = (await this.ai.run(this.modelName, {
        messages: request.messages,
        response_format: { type: "json_schema", json_schema: request.jsonSchema },
      })) as { response?: unknown };
      const raw = result?.response;
      const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? result ?? {});
      return { text, providerId: this.id, modelName: this.modelName, latencyMs: Date.now() - started };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Workers AI call failed";
      const retryable = /429|rate|timeout|temporar/i.test(message);
      throw new ProviderError(message, retryable ? 429 : 502, true);
    }
  }
}

export class FallbackProvider implements LlmProvider {
  readonly isTestProvider: boolean;
  readonly id: string;
  readonly label: string;
  readonly modelName: string;

  constructor(
    private readonly primary: LlmProvider,
    private readonly fallback: LlmProvider,
  ) {
    this.id = `${primary.id}+${fallback.id}`;
    this.label = `${primary.label} with fallback ${fallback.label}`;
    this.modelName = primary.modelName;
    this.isTestProvider = primary.isTestProvider && fallback.isTestProvider;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    try {
      return await this.primary.complete(request);
    } catch (error) {
      const response = await this.fallback.complete(request);
      return {
        ...response,
        modelName: `${response.modelName} (fallback after ${this.primary.modelName})`,
      };
    }
  }
}
