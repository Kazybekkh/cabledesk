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

function tokenBudget(request: ModelRequest, modelName = ""): number {
  if (request.maxTokens) return request.maxTokens;
  const reasoning = /gpt-oss/i.test(modelName);
  if (request.schemaName === "intake") return reasoning ? 1800 : 700;
  if (request.schemaName === "engineering") return reasoning ? 1200 : 360;
  if (request.schemaName === "commercial") return reasoning ? 900 : 280;
  return reasoning ? 700 : 180;
}

function workersAiBody(request: ModelRequest, mode: "json_schema" | "json_object", modelName = ""): Record<string, unknown> {
  return {
    messages: request.messages,
    temperature: 0,
    max_tokens: tokenBudget(request, modelName),
    response_format: mode === "json_schema"
      ? { type: "json_schema", json_schema: request.jsonSchema }
      : { type: "json_object" },
  };
}

const NEURON_RATES = {
  llama: { input: 26668, output: 204805 },
  gptOss: { input: 18182, output: 27273 },
} as const;

function neuronRates(modelName: string): { input: number; output: number } {
  return /gpt-oss/i.test(modelName) ? NEURON_RATES.gptOss : NEURON_RATES.llama;
}

function usageRecord(payload: unknown): Record<string, unknown> | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const obj = payload as Record<string, unknown>;
  if (obj.usage && typeof obj.usage === "object") return obj.usage as Record<string, unknown>;
  if (obj.result) return usageRecord(obj.result);
  return undefined;
}

export function estimateNeurons(modelName: string, promptTokens: number, completionTokens: number): number {
  const rates = neuronRates(modelName);
  return (promptTokens * rates.input + completionTokens * rates.output) / 1_000_000;
}

export function estimateNeuronsFromText(modelName: string, prompt: string, completion: string): number {
  return estimateNeurons(modelName, Math.ceil(prompt.length / 3), Math.ceil(completion.length / 3));
}

export function workersAiNeurons(payload: unknown, modelName = ""): number | undefined {
  const usage = usageRecord(payload);
  if (!usage) return undefined;
  if (typeof usage.neurons === "number") return usage.neurons;
  const promptTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : undefined;
  const completionTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined;
  if (promptTokens == null && completionTokens == null) return undefined;
  return estimateNeurons(modelName, promptTokens ?? 0, completionTokens ?? 0);
}

function requestPromptText(request: ModelRequest): string {
  return `${request.messages.map((message) => message.content).join("\n")}\n${JSON.stringify(request.jsonSchema)}`;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part) return String((part as { text: unknown }).text ?? "");
      return "";
    }).join("");
  }
  if (content && typeof content === "object") return JSON.stringify(content);
  return "";
}

/** Accept Cloudflare `{response}`, OpenAI `choices`, and reasoning `output` shapes. */
export function workersAiText(payload: unknown): string {
  if (typeof payload === "string") return payload;
  if (!payload || typeof payload !== "object") return "";
  const obj = payload as Record<string, unknown>;
  const choices = obj.choices as Array<{ message?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown } }> | undefined;
  const choiceText = contentText(choices?.[0]?.message?.content);
  if (choiceText.trim()) return choiceText;
  if (typeof obj.response === "string" && obj.response.trim()) return obj.response;
  if (obj.response && typeof obj.response === "object") return JSON.stringify(obj.response);
  if (Array.isArray(obj.output)) {
    for (const item of obj.output) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (rec.type === "reasoning") continue;
      const nested = contentText(rec.content) || workersAiText(rec);
      if (nested.trim()) return nested;
    }
  }
  if (obj.result) return workersAiText(obj.result);
  for (const [key, value] of Object.entries(obj)) {
    if (key === "reasoning" || key === "reasoning_content") continue;
    if (typeof value === "string" && value.includes("{") && value.includes("}")) return value;
  }
  return "";
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new ProviderError("Model request timed out", 504, true)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function jsonModeFailed(message: string): boolean {
  return /json mode couldn't be met|json_schema|response_format|schema/i.test(message);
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
    const endpoint = `${this.baseUrl.replace(/\/$/, "")}/chat/completions`;
    const messages = [
      ...request.messages,
      { role: "system", content: schemaInstruction(request) },
    ];
    let response = await postJson(
      endpoint,
      headers,
      {
        model: this.modelName,
        temperature: 0,
        max_tokens: tokenBudget(request, this.modelName),
        messages,
        response_format: {
          type: "json_schema",
          json_schema: { name: request.schemaName, schema: request.jsonSchema },
        },
      },
      request.timeoutMs,
    );
    if (response.status === 400) {
      response = await postJson(
        endpoint,
        headers,
        {
          model: this.modelName,
          temperature: 0,
          max_tokens: tokenBudget(request, this.modelName),
          messages,
          response_format: { type: "json_object" },
        },
        request.timeoutMs,
      );
    }
    if (response.status === 429) throw new ProviderError("Model rate limited", 429, true);
    if (!response.ok) {
      throw new ProviderError(`Model HTTP ${response.status}`, response.status, response.status >= 500);
    }
    const payload = await response.json();
    const text = workersAiText(payload);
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
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.modelName}`;
    const headers = { authorization: `Bearer ${this.apiToken}` };
    let response = await postJson(url, headers, workersAiBody(request, "json_schema", this.modelName), request.timeoutMs);
    if (!response.ok) {
      const detail = await response.text();
      if (response.status === 400 || jsonModeFailed(detail)) {
        response = await postJson(url, headers, workersAiBody(request, "json_object", this.modelName), request.timeoutMs);
      } else if (response.status === 429) {
        throw new ProviderError("Workers AI rate limited", 429, true);
      } else {
        throw new ProviderError(`Workers AI HTTP ${response.status}`, response.status, response.status >= 500);
      }
    }
    if (response.status === 429) throw new ProviderError("Workers AI rate limited", 429, true);
    if (!response.ok) throw new ProviderError(`Workers AI HTTP ${response.status}`, response.status, response.status >= 500);
    const payload = await response.json();
    const text = workersAiText(payload);
    if (!text) throw new ProviderError("Workers AI returned an empty completion", 502, true);
    return {
      text,
      providerId: this.id,
      modelName: this.modelName,
      latencyMs: Date.now() - started,
      neurons: workersAiNeurons(payload, this.modelName) ?? estimateNeuronsFromText(this.modelName, requestPromptText(request), text),
    };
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
      let result: unknown;
      try {
        result = await withTimeout(this.ai.run(this.modelName, workersAiBody(request, "json_schema", this.modelName)), request.timeoutMs);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Workers AI call failed";
        if (!jsonModeFailed(message)) throw error;
        result = await withTimeout(this.ai.run(this.modelName, workersAiBody(request, "json_object", this.modelName)), request.timeoutMs);
      }
      const text = workersAiText(result);
      if (!text) throw new ProviderError("Workers AI returned an empty completion", 502, true);
      return {
        text,
        providerId: this.id,
        modelName: this.modelName,
        latencyMs: Date.now() - started,
        neurons: workersAiNeurons(result, this.modelName) ?? estimateNeuronsFromText(this.modelName, requestPromptText(request), text),
      };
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
    } catch {
      const response = await this.fallback.complete(request);
      return {
        ...response,
        modelName: `${response.modelName} (fallback after ${this.primary.modelName})`,
      };
    }
  }
}
