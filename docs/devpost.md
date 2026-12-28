# CableDesk

**Tagline:** A multi-agent RFQ desk that turns messy cable requests into checked, priced quotes.

## Inspiration

I am a Computer Science student at the University of Exeter, and I have worked in my family's electric cable manufacturing business. I have watched RFQs arrive as rushed emails: a length here, a motor rating there, sometimes a size that will not survive a voltage-drop check. Small works often quote from memory and a spreadsheet. That is slow, and a wrong cross-section is expensive. I wanted a desk that could read the messy request, do the engineering properly, and still stop when a person needs to look.

## What it does

CableDesk takes a pasted RFQ or a sample request and runs a team of agents. Intake extracts cores, size, length, voltage, load, insulation, and installation. Engineering sizes the conductor with deterministic tools for ampacity and voltage drop. Costing prices a synthetic bill of materials. Scheduling estimates lead time from stock and extrusion rates. An independent auditor recomputes every number and can send work back. If the request is ambiguous, out of spec, high value, or tries to jailbreak the desk, the quote waits for human approval.

The web app shows the RFQ input, a live agent trace, the quote with line items and checks, approval controls, run history, and a reliability view. There is also a way to inject a tool failure, malformed model output, or a rate limit and watch the desk recover.

## How I built it

I built a shared TypeScript orchestrator that runs locally in Node and, when deployed, inside Cloudflare Durable Objects. The Worker stays thin because the free plan has a tight CPU limit on ordinary HTTP requests. Each run is durable, traced, and budgeted. The LLM is pluggable: Workers AI for Cloudflare, llama.cpp with Qwen2.5-1.5B-Instruct for local work, and optional Hugging Face or OpenAI-compatible endpoints. Tests use a clearly labeled deterministic provider, never presented as a real model.

Engineering and pricing math never come from the model. The model extracts fields and may write a short commercial note. Ampacity, voltage drop, catalog price, and lead time come from code. The auditor calls those same tools again.

## Challenges

The hard part was keeping the language model useful without letting it invent a quote. Small local models sometimes return almost-correct JSON, so I added schema validation, coercion, retries, and a deterministic extractor fallback. Another challenge was designing for Cloudflare free-tier limits: Durable Objects hold the run, and the Worker only routes. I also had to keep the demo honest. The manufacturer is fictional, the catalog is synthetic, and the engineering tables are labeled approximations of IEC and BS methods.

## Accomplishments

I have a working desk that can quote a clear lighting request, upsize a long run, escalate an incomplete note, refuse to be priced at 1 GBP by an injection attempt, and recover from injected tool and model faults. The trace makes each step inspectable. The evaluation harness records measured pass rates for a labeled set of synthetic RFQs and fault cases.

## What I learned

I learned that a useful agent system is mostly contracts: schemas, tool boundaries, budgets, and an auditor that does not trust the previous step. I also learned that a factory workflow needs a human gate. Autonomy is valuable when it prepares a quote. It is dangerous when it silently releases one.

## What's next

Next I would add multi-line RFQs from real spreadsheet paste, a proper customer PDF quote, and calibration of the demo tables against a manufacturer's own certified data under their control. I would also deploy the Worker to my Cloudflare account and measure Workers AI latency on the same evaluation set.
