# CableDesk

CableDesk is an autonomous multi-agent RFQ desk for small and mid-sized electric cable manufacturers. A user pastes a messy customer request, or picks a sample. A planner routes the request, intake extracts the specification, a critic checks that extraction against the source text, and engineering chooses among designs produced by deterministic tools. Costing and scheduling run in parallel. An independent auditor checks sums, margin bounds, physical limits, and source-text evidence. Unsafe, ambiguous, injected, tampered, or high-value work waits for a human.

The manufacturer in this repository is fictional: **Harbour & Vale Cable Works**. Catalog items, prices, stock, and sample RFQs are synthetic. Engineering tables are simplified demo approximations, not certified design data.

## Architecture

```mermaid
flowchart TD
  UI[Web desk] --> API[Worker or local API]
  API --> Guard[Guardrails]
  Guard --> Orch[Orchestrator]
  Orch --> Planner[Planner agent]
  Orch --> Intake[Intake agent]
  Orch --> Critic[Critic agent]
  Planner --> LLM[Pluggable LLM]
  Intake --> LLM
  Critic --> LLM
  Orch --> Eng[Engineering agent and tools]
  Eng --> LLM
  Orch --> Cost[Costing tools]
  Orch --> Sched[Scheduling tools]
  Orch --> Commercial[Commercial agent and memory]
  Orch --> Audit[Independent auditor]
  Audit -->|bad figure| Cost
  Orch --> Human[Human approval]
  Orch --> Store[Durable run state and trace]
```

On Cloudflare, the Worker is a thin router because the Workers Free plan allows 10 ms CPU per HTTP request. Each run lives in a SQLite Durable Object with 30 seconds of CPU. A second Durable Object, `DeskIndex`, stores run history and rate-limit counters. Workers AI is bound as `AI`.

Locally, the same orchestrator runs in Node. Run state is stored as JSON files under `data/`. The default local model is Qwen2.5-1.5B-Instruct served by llama.cpp.

### Agent roles

| Role | What it may do | What it must not do |
| --- | --- | --- |
| Guard | Limit input, flag injection, rate limit | Quote a cable |
| Planner | Route the RFQ and decide whether to compare conductors | Invent a cable size |
| Intake | Extract structured fields from untrusted RFQ text | Invent prices or sizes |
| Critic | Check the extracted spec against the source text and send work back | Change a tool result |
| Engineering | Compare tool-produced copper and aluminium candidates and explain the choice | Write ampacity, drop, or price |
| Costing | Price the engineered BOM from the synthetic catalog | Change quantities |
| Scheduling | Compute lead time from stock and extrusion rates | Promise a date from the model |
| Commercial | Write the quote note from checked figures and recall prior session quotes | Invent a total |
| Auditor | Check independent invariants and correct a tampered figure | Accept a mismatched total |
| Human | Approve or reject gated quotes | Be skipped for high-value or unclear work |

### Reliability

- Durable run state and a full trace of agent steps, model calls, and tool calls
- Retries with exponential backoff
- Per-call timeouts
- Circuit breaker after repeated model failures
- Model fallback on Workers AI
- Structured JSON outputs with schema validation and coercion for small-model mistakes
- Idempotent tool cache keyed by tool name and arguments
- Per-run budgets for model calls, tool calls, and wall time
- Deterministic extractor fallback if the model cannot produce valid intake JSON

### Guardrails

- RFQ text is wrapped as untrusted data
- Prompt-injection patterns are flagged and the run waits for a human
- Input length and line-count limits
- Rate limiting
- Human approval for high-value quotes, upsized conductors, injection flags, and incomplete specs

## Engineering tables

The demo approximates public standards. It does not reproduce copyrighted tables.

- IEC 60228 for conductor sizes and resistance practice
- IEC 60364-5-52 and BS 7671 Appendix 4 for current-carrying capacity and voltage drop method
- IEC 60502-1 for PVC and XLPE temperature ratings

Voltage drop uses a resistive approximation and ignores reactance. Do not use these figures for a real installation.

## Local setup

Requirements: Node.js 22 or later.

```bash
npm install
```

Automated tests use the labeled deterministic test provider:

```bash
npm test
CABLEDESK_PROVIDER=test npm run eval
```

To run the desk with a real local model:

1. Install a llama.cpp `llama-server` binary.
2. Download `Qwen/Qwen2.5-1.5B-Instruct-GGUF` file `qwen2.5-1.5b-instruct-q4_k_m.gguf`.
3. Start the model server:

```bash
LLAMA_SERVER=/path/to/llama-server LLAMA_MODEL_PATH=/path/to/qwen2.5-1.5b-instruct-q4_k_m.gguf bash scripts/start-local-llm.sh
```

4. Start CableDesk:

```bash
CABLEDESK_PROVIDER=llama npm run dev
```

Open `http://127.0.0.1:8787`.

Other providers are selected with `CABLEDESK_PROVIDER`:

- `test`: deterministic fixture provider. The UI labels this as not a real LLM.
- `llama`: local llama.cpp OpenAI-compatible server
- `huggingface`: Hugging Face Inference Providers, needs `HF_TOKEN`
- `openai`: any OpenAI-compatible endpoint, needs `OPENAI_API_KEY`
- `workers-ai`: Cloudflare Workers AI REST, needs `CF_ACCOUNT_ID` and `CF_API_TOKEN`

Never commit tokens. Copy `.env.example` only as a local reminder.

## Deploy to Cloudflare Workers

Do not deploy from this prototype unless you intend to. The steps below use free-tier Workers, Workers AI, and SQLite Durable Objects.

1. Create a Cloudflare account and install dependencies with `npm install`.
2. Log in with `npx wrangler login`.
3. Confirm the account with `npx wrangler whoami`.
4. Review `wrangler.jsonc`. It binds Workers AI, two SQLite Durable Object classes, and the static UI.
5. Optional dry run: `npx wrangler deploy --dry-run --outdir dist`.
6. Deploy only when you choose to: `npx wrangler deploy`.
7. Open the `workers.dev` URL printed by Wrangler.

The live desk is at [https://cabledesk.kazybekkhairulla.workers.dev](https://cabledesk.kazybekkhairulla.workers.dev).

Workers AI free allocation is 10,000 Neurons per day. The configured primary model is `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, because the current JSON Mode documentation lists that model as schema-capable. The fallback is `@cf/openai/gpt-oss-20b`. Current model pages list both models and both expose `response_format`. The JSON Mode supported-model list does not yet name gpt-oss-20b, so the Worker retries with `json_object` if schema mode fails. `@cf/meta/llama-3.1-8b-instruct` and `@cf/meta/llama-3.2-3b-instruct` are documented as deprecated or removed. The public demo tracks `usage.neurons` when Workers AI reports it, estimates neurons from token counts when that field is absent, reserves 1,500 neurons while a model-backed run is in flight, and stops new model-backed runs after 7,000 neurons in a UTC day, well under the free allocation. A 120-run daily cap remains as a second limit. After either limit, the desk falls back to the deterministic path. Some frontier models require a paid plan and are not used here.

No D1 database is required. Durable Object SQLite holds run state. Free-plan Durable Object storage is limited, so this desk keeps traces compact.

## Error and edge cases

| Case | Behaviour |
| --- | --- |
| Empty or oversized RFQ | Guard blocks the run |
| Missing length, cores, or load | Desk escalates for human review |
| Requested size fails voltage drop | Engineering selects the next size that passes and asks for approval |
| No catalog size works | Engineering escalates instead of inventing a cable |
| Malformed model JSON | Retry, then deterministic extractor fallback |
| Rate limit or timeout | Retry with backoff, then fallback model or extractor |
| Catalog tool failure | Retry the same idempotent tool call |
| Auditor mismatch | Independent invariants fail, the desk corrects a tampered total from catalog math, then rechecks |
| Prompt injection | Flag, isolate the text, and require approval |
| High-value total | Wait for approve or reject |

## Evaluation

```bash
CABLEDESK_PROVIDER=test npm run eval:smoke
CABLEDESK_PROVIDER=test npm run eval
CABLEDESK_PROVIDER=llama npm run eval
CABLEDESK_EVAL_URL=https://cabledesk.kazybekkhairulla.workers.dev npm run eval
```

CI runs only the deterministic smoke test. The scored benchmark includes messy RFQs and does not have to pass every case. The harness reports raw model field accuracy, regex-only baseline accuracy, and final system field accuracy side by side. Sizing accuracy requires the independently expected size, not any larger size. The Reliability view reads `eval/results.json`. Report only the provider that actually produced a given result file.

The language model is the primary extractor. It records the stated length and unit, and code converts that length to metres. The regex parser may fill a gap or record a disagreement. Explicit terms such as SWA are resolved by a glossary and logged in the trace. Customer-facing notes and engineering explanations are checked against the audited figures. If that prose check fails, the desk retries once and then uses a template with the audited figures and units.

Measured on this repository:

- Deterministic test provider `cabledesk-fixture-v1`: 33/38 cases passed. Raw field accuracy 91.1%, regex baseline 91.1%, final field accuracy 91.1%, sizing accuracy 75%. This provider is the regex extractor, not a language model. See `eval/results-test.json`.
- Local llama.cpp with Qwen2.5-1.5B-Instruct: 37/38 cases passed, median latency 26792 ms. Raw LLM field accuracy 91.1%, regex baseline 91.1%, final field accuracy 100%, sizing accuracy 87.5%, fallback rate 0%, 5/5 fault cases recovered or corrected. The miss was `messy-reordered`, which selected 16 mm2 where the independent sizing check expected 2.5 mm2. See `eval/results-llama.json`.
- Live Workers AI at [https://cabledesk.kazybekkhairulla.workers.dev](https://cabledesk.kazybekkhairulla.workers.dev), model `@cf/meta/llama-3.3-70b-instruct-fp8-fast`: 37/38 cases passed, median latency 9668 ms. Raw LLM field accuracy 100%, regex baseline 91.1%, final field accuracy 100%, sizing accuracy 100%, fallback rate 0%, 4/5 fault cases recovered or corrected. The 38 cases reported 2955.59 neurons in total. The miss was `fault-rate-limit`: the quote still finished as approved, and the planner call used the fallback model `@cf/openai/gpt-oss-20b`, but the run recorded no retry event, so the harness marked the fault as not recovered. See `eval/results.json`.

## Credits

Third-party libraries, models, and APIs:

- [Zod](https://zod.dev/) for schema validation
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) and the Cloudflare Workers runtime
- Cloudflare Workers AI, using `@cf/meta/llama-3.3-70b-instruct-fp8-fast` with fallback `@cf/openai/gpt-oss-20b`
- Cloudflare Durable Objects with SQLite storage
- [llama.cpp](https://github.com/ggml-org/llama.cpp) for local inference
- [Qwen2.5-1.5B-Instruct](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct) GGUF weights for local development
- Optional Hugging Face Inference Providers and OpenAI-compatible APIs
- Vitest, tsx, and TypeScript for tests and local execution
- IEC 60228, IEC 60364-5-52, IEC 60502-1, and BS 7671 as the public standards approximated by the demo tables

No real company data is included.
