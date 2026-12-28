import { OpenAiCompatProvider, WorkersAiBindingProvider, WorkersAiRestProvider, type WorkersAiBinding } from "./providers/http";
import { FaultInjectingProvider } from "./providers/faults";
import { TestProvider } from "./providers/test-provider";
import type { DemoFaults, LlmProvider } from "./types";

export interface ProviderEnv {
  CABLEDESK_PROVIDER?: string;
  LLAMA_BASE_URL?: string;
  LLAMA_MODEL?: string;
  HF_TOKEN?: string;
  HF_MODEL?: string;
  OPENAI_BASE_URL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: string;
  WORKERS_AI_MODEL?: string;
  WORKERS_AI_FALLBACK_MODEL?: string;
}

export function createProvider(env: ProviderEnv, faults: DemoFaults = {}, ai?: WorkersAiBinding): LlmProvider {
  const kind = (env.CABLEDESK_PROVIDER ?? "test").toLowerCase();
  const wrap = (provider: LlmProvider) => new FaultInjectingProvider(provider, faults);
  if (kind === "test") return wrap(new TestProvider(faults));
  if (kind === "llama") {
    return wrap(new OpenAiCompatProvider(
      "llama",
      "Local llama.cpp Qwen2.5-1.5B-Instruct",
      env.LLAMA_MODEL ?? "qwen2.5-1.5b-instruct",
      env.LLAMA_BASE_URL ?? "http://127.0.0.1:8081/v1",
    ));
  }
  if (kind === "huggingface") {
    if (!env.HF_TOKEN) throw new Error("HF_TOKEN is required for the Hugging Face provider.");
    return wrap(new OpenAiCompatProvider(
      "huggingface",
      "Hugging Face Inference Providers",
      env.HF_MODEL ?? "Qwen/Qwen2.5-7B-Instruct",
      "https://router.huggingface.co/v1",
      env.HF_TOKEN,
    ));
  }
  if (kind === "openai") {
    if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is required for the OpenAI-compatible provider.");
    return wrap(new OpenAiCompatProvider(
      "openai",
      "OpenAI-compatible API",
      env.OPENAI_MODEL ?? "gpt-4o-mini",
      env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
      env.OPENAI_API_KEY,
    ));
  }
  if (kind === "workers-ai") {
    const model = env.WORKERS_AI_MODEL ?? "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    if (ai) return wrap(new WorkersAiBindingProvider(model, ai));
    if (env.CF_ACCOUNT_ID && env.CF_API_TOKEN) return wrap(new WorkersAiRestProvider(model, env.CF_ACCOUNT_ID, env.CF_API_TOKEN));
    throw new Error("Workers AI needs an AI binding or CF_ACCOUNT_ID and CF_API_TOKEN.");
  }
  throw new Error(`Unknown provider ${kind}`);
}

export function createFallbackProvider(env: ProviderEnv, ai?: WorkersAiBinding): LlmProvider | undefined {
  const fallbackModel = env.WORKERS_AI_FALLBACK_MODEL;
  if ((env.CABLEDESK_PROVIDER ?? "") === "workers-ai" && fallbackModel) {
    if (ai) return new WorkersAiBindingProvider(fallbackModel, ai);
    if (env.CF_ACCOUNT_ID && env.CF_API_TOKEN) {
      return new WorkersAiRestProvider(fallbackModel, env.CF_ACCOUNT_ID, env.CF_API_TOKEN);
    }
  }
  return undefined;
}
