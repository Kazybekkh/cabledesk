# CableDesk

**Tagline:** A multi-agent RFQ desk that turns messy cable requests into checked, priced quotes.

## Inspiration

I study Computer Science at the University of Exeter and have worked at my family's cable manufacturing business. I built CableDesk as a quoting desk for small and mid-sized cable works, where a request often arrives as unstructured text and the quote still has to be engineered, priced, and checked.

## What it does

CableDesk takes a pasted RFQ or a sample request and runs a team of agents. A planner decides whether the request can be quoted and whether copper and aluminium designs should be compared. Intake extracts the specification, including multi-line requests. A critic checks that extraction against the original text and can send the work back. Engineering asks deterministic tools for candidate designs, then chooses among those candidates and explains the trade-off. Costing and scheduling run in parallel. A commercial agent writes the quote note from the checked figures and can recall a returning customer's earlier quotes in the same browser session. An independent auditor checks sums, margin bounds, physical limits, and whether extracted numbers appear in the source text. If a figure is tampered with, the auditor catches it and corrects the quote. Ambiguous, injected, upsized, high-value, or degraded runs wait for a person.

The web app shows the RFQ input, a visual agent pipeline, a live trace with readable step names, the quote, approval controls, session-scoped history, and a reliability view.

## How I built it

I built a shared TypeScript orchestrator that runs locally in Node and, when deployed, inside Cloudflare Durable Objects. The Worker stays thin because the free plan has a tight CPU limit on ordinary HTTP requests. Each run is durable, traced, and budgeted. The LLM is pluggable. Local development uses llama.cpp with Qwen2.5-1.5B-Instruct. The Cloudflare config uses `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, with `@cf/openai/gpt-oss-20b` as fallback. Current Cloudflare model pages list both of those models. The older `@cf/meta/llama-3.1-8b-instruct` and `@cf/meta/llama-3.2-3b-instruct` pages say those models are deprecated or removed. The JSON Mode documentation lists Llama 3.3 70B as a schema-capable model. The gpt-oss-20b model page exposes `response_format`, and the Worker falls back to JSON object mode if schema mode fails. Tests use a clearly labeled deterministic provider, never presented as a real model.

Engineering and pricing math never come from the model. Ampacity, voltage drop, catalog price, and lead time come from code. The auditor does not trust the earlier agents. It recomputes physical checks from its own formulas and checks commercial invariants separately.

## Challenges

Small models sometimes return almost-correct JSON, including a zero where a value was simply not stated. I tightened normalization so those replies can pass on the first attempt, and I kept a deterministic extractor as a labeled fallback. Another challenge was the free-tier Workers AI budget. A public demo therefore has a daily run cap and falls back to the deterministic path when that cap is reached. I also scoped history and approvals to a browser session so visitors cannot open each other's runs.

## Accomplishments

The desk can quote a clear lighting request, compare designs, handle a multi-line RFQ, upsize a long run, escalate an incomplete note, refuse a price override hidden in an injection attempt, recover from tool and model faults, and correct a tampered total. The evaluation harness records measured extraction accuracy, sizing accuracy, fallback rate, and fault recovery for the provider that actually ran.

## What I learned

A useful agent system needs decisions, not only extraction. Those decisions still have to sit behind schemas, tool boundaries, budgets, and an auditor that checks invariants instead of repeating the same function call. A factory workflow also needs a human gate before a quote is released.

## What's next

Next I would deploy the Worker to my Cloudflare account and measure Workers AI on the same evaluation set. I would also add a customer PDF quote and let a manufacturer load its own certified tables under its control.
