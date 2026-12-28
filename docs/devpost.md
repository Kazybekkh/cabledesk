# CableDesk

**Tagline:** A multi-agent RFQ desk that turns messy cable requests into checked, priced quotes.

## Inspiration

I study Computer Science at the University of Exeter and have worked at my family's cable manufacturing business. I built CableDesk as a quoting desk for small and mid-sized cable works, where a request often arrives as unstructured text and the quote still has to be engineered, priced, and checked.

## What it does

CableDesk takes a pasted RFQ or a sample request and runs a team of agents. A planner decides whether the request can be quoted and whether copper and aluminium designs should be compared. Intake is the primary extractor, including multi-line requests and messier phrasing. The model records the stated length and unit, and code converts that length to metres. A regex parser can fill a gap or flag a disagreement, but it does not silently overwrite the model. Explicit terms such as SWA are resolved by a glossary. Customer-facing notes keep the audited figures and units, and the company is preferred as the customer. A critic checks that extraction against the original text and can send the work back. Engineering asks deterministic tools for candidate designs, then chooses among those candidates and explains the trade-off. Costing and scheduling run in parallel. A commercial agent writes a customer-facing quote note from the checked figures. Prior quotes stay in the internal memory view. An independent auditor checks sums, margin bounds, physical limits, and whether extracted numbers are grounded in the source text, including unit conversions and spelled-out numbers. If a figure is tampered with, the auditor catches it and corrects the quote. Ambiguous, injected, upsized, high-value, or degraded runs wait for a person.

The web app shows the RFQ input, a visual agent pipeline, a live trace with readable step names, the quote, approval controls, session-scoped history, and a reliability view.

## How I built it

I built a shared TypeScript orchestrator that runs locally in Node and, when deployed, inside Cloudflare Durable Objects. The Worker stays thin because the free plan has a tight CPU limit on ordinary HTTP requests. Each run is durable, traced, and budgeted. The LLM is pluggable. Local development uses llama.cpp with Qwen2.5-1.5B-Instruct. The Cloudflare config uses `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, with `@cf/openai/gpt-oss-20b` as fallback. Current Cloudflare model pages list both of those models. The older `@cf/meta/llama-3.1-8b-instruct` and `@cf/meta/llama-3.2-3b-instruct` pages say those models are deprecated or removed. The JSON Mode documentation lists Llama 3.3 70B as a schema-capable model. The gpt-oss-20b model page exposes `response_format`, and the Worker falls back to JSON object mode if schema mode fails. Tests use a clearly labeled deterministic provider, never presented as a real model.

Engineering and pricing math never come from the model. Ampacity, voltage drop, catalog price, and lead time come from code. The auditor does not trust the earlier agents. It recomputes physical checks from its own formulas and checks commercial invariants separately.

## Challenges

Small models sometimes return almost-correct JSON, including a zero where a value was simply not stated. I tightened normalization so those replies can pass on the first attempt, and I kept a deterministic extractor as a labeled fallback. The earlier reconcile step was too aggressive: it replaced model fields with regex output, so a high field score could measure the parser rather than the model. The model is now primary, and the evaluation reports raw model accuracy, regex baseline accuracy, and final accuracy separately. Another challenge was the free-tier Workers AI budget. A public demo therefore tracks neurons and falls back to the deterministic path before the free daily allocation is exhausted. I also scoped history and approvals to a browser session so visitors cannot open each other's runs.

## Accomplishments

The desk can quote a clear lighting request, compare designs, handle a multi-line RFQ, upsize a long run, escalate an incomplete note, refuse a price override hidden in an injection attempt, recover from tool and model faults, and correct a tampered total. The evaluation harness records raw model accuracy, regex baseline accuracy, final field accuracy, exact sizing accuracy, fallback rate, and fault recovery for the provider that actually ran. Messy RFQs are included, and a non-perfect score is reported as measured.

## What I learned

A useful agent system needs decisions, not only extraction. Those decisions still have to sit behind schemas, tool boundaries, budgets, and an auditor that checks invariants instead of repeating the same function call. A factory workflow also needs a human gate before a quote is released.

## Live results

The desk is live at [https://cabledesk.kazybekkhairulla.workers.dev](https://cabledesk.kazybekkhairulla.workers.dev). The live evaluation used Cloudflare Workers AI model `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.

Measured on that deployment: 37/38 cases passed, median latency 9668 ms. Raw model field accuracy 100%, regex baseline 91.1%, final field accuracy 100%, sizing accuracy 100%, fallback rate 0%, and 4/5 fault cases recovered or corrected. The 38 cases reported 2955.59 neurons in total. The miss was `fault-rate-limit`: the quote finished as approved after the planner call used fallback model `@cf/openai/gpt-oss-20b`, but the harness requires a retry event and marked that fault as not recovered.

## What's next

A customer PDF quote, and a way for a manufacturer to load its own certified tables under its control.
