const state = {
  view: "desk",
  runId: null,
  poll: null,
};

const $ = (id) => document.getElementById(id);

function money(value) {
  return `£${Number(value).toFixed(2)}`;
}

async function api(path, options) {
  const response = await fetch(path, { credentials: "same-origin", ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

const PIPELINE = [
  ["guard", "Guard"],
  ["planner", "Planner"],
  ["intake", "Intake"],
  ["critic", "Critic"],
  ["engineering", "Engineering"],
  ["commercial", "Commercial"],
  ["auditor", "Auditor"],
];

function renderPipeline(trace) {
  const seen = new Set((trace || []).map((event) => event.agent));
  $("pipeline").innerHTML = PIPELINE.map(([id, label]) => {
    const done = seen.has(id) && (trace || []).some((event) => event.agent === id && event.status === "ok");
    const active = seen.has(id) && !done;
    return `<li class="${done ? "done" : active ? "active" : ""}">${label}</li>`;
  }).join("");
}

function setView(view) {
  state.view = view;
  for (const button of document.querySelectorAll(".nav")) {
    button.classList.toggle("active", button.dataset.view === view);
  }
  $("view-desk").hidden = view !== "desk";
  $("view-history").hidden = view !== "history";
  $("view-eval").hidden = view !== "eval";
  if (view === "history") loadHistory();
  if (view === "eval") loadEval();
}

function renderTrace(trace) {
  renderPipeline(trace);
  $("trace").innerHTML = trace.map((event) => {
    const raw = event.detail?.error || event.detail?.reason || event.detail?.note || event.detail?.totalGbp || "";
    const detail = String(raw).slice(0, 140);
    return `<li class="${event.status}">
      <strong>${event.name}</strong>
      <small>${event.agent} · ${event.status}${event.durationMs != null ? ` · ${event.durationMs} ms` : ""}${detail ? ` · ${detail}` : ""}</small>
    </li>`;
  }).join("") || "<li>No steps yet.</li>";
}

function renderQuote(run) {
  const quote = run.quote;
  if (!quote) {
    $("quotePanel").hidden = true;
    return;
  }
  $("quotePanel").hidden = false;
  $("quoteNumber").textContent = quote.quoteNumber;
  const lines = quote.costing.lines.map((line) => `<tr>
    <td>${line.sku}</td><td>${line.description}</td><td>${line.quantityM} m</td>
    <td>${money(line.unitPriceGbp)}</td><td>${money(line.lineTotalGbp)}</td>
  </tr>`).join("");
  const checks = quote.engineering.flatMap((line) => line.checks.map((check) =>
    `<div class="check ${check.pass ? "" : "fail"}"><strong>${check.label}</strong><div>${check.detail}</div></div>`
  )).join("");
  const findings = quote.audit.findings.map((finding) => `<li>${finding.severity}: ${finding.message}</li>`).join("");
  const choices = (run.decision?.choices || []).map((choice) => `<li>${choice.explanation}</li>`).join("");
  const memory = run.memory?.priorQuotes?.length
    ? `<p>Memory: ${run.memory.priorQuotes.length} earlier quote(s) for ${run.memory.customerName}.</p>`
    : "";
  $("quoteBody").innerHTML = `
    <p>${quote.narrative}</p>
    <p><strong>${quote.customerName || "Customer not named"}</strong>${quote.contactName ? ` · ${quote.contactName}` : ""} · ${quote.projectRef || "No project ref"} · lead time ${quote.schedule.leadTimeDays} days · promise ${quote.schedule.promiseDate}</p>
    <table class="lines"><thead><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Unit</th><th>Total</th></tr></thead><tbody>${lines}</tbody></table>
    <p>Material ${money(quote.costing.materialGbp)} · conversion ${money(quote.costing.conversionGbp)} · margin ${money(quote.costing.marginGbp)} · <strong>Total ${money(quote.costing.totalGbp)}</strong></p>
    <h3>Engineering checks</h3>
    <div class="checks">${checks}</div>
    <h3>Engineering decision</h3>
    <ul>${choices || "<li>No design choice recorded.</li>"}</ul>
    ${memory}
    <h3>Auditor</h3>
    <ul>${findings}</ul>
    ${quote.audit.corrected ? "<p>The auditor corrected a figure before release.</p>" : ""}
    <p class="disclaimer">${quote.standardsNote}</p>
  `;
  const waiting = run.status === "awaiting_approval";
  $("approvalBox").hidden = !waiting;
  $("approvalReasons").innerHTML = (quote.approvalReasons || []).map((reason) => `<li>${reason}</li>`).join("");
}

async function refreshRun() {
  if (!state.runId) return;
  const run = await api(`/api/runs/${state.runId}`);
  $("formError").hidden = true;
  $("runStatus").textContent = run.status.replaceAll("_", " ");
  renderTrace(run.trace || []);
  renderQuote(run);
  if (["approved", "rejected", "failed", "blocked", "awaiting_approval"].includes(run.status)) {
    clearInterval(state.poll);
    state.poll = null;
  }
}

async function startRun() {
  $("formError").hidden = true;
  const text = $("rfqText").value;
  const faults = {
    toolFailureOnce: $("faultTool").checked,
    malformedModelOnce: $("faultModel").checked,
    rateLimitOnce: $("faultRate").checked,
    tamperTotalOnce: $("faultTamper").checked,
  };
  try {
    const created = await api("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, faults }),
    });
    state.runId = created.id;
    $("runStatus").textContent = "running";
    $("quotePanel").hidden = true;
    clearInterval(state.poll);
    state.poll = setInterval(() => refreshRun().catch(() => {}), 500);
    await refreshRun();
  } catch (error) {
    $("formError").hidden = false;
    $("formError").textContent = error.message;
  }
}

async function decide(decision) {
  if (!state.runId) return;
  await api(`/api/runs/${state.runId}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision, note: $("approvalNote").value }),
  });
  await refreshRun();
}

async function loadHistory() {
  const rows = await api("/api/runs");
  $("historyBody").innerHTML = rows.map((row) => `<tr>
    <td><button class="ghost" data-run="${row.id}">${row.id.slice(-8)}</button></td>
    <td>${row.customerName || "n/a"}</td>
    <td>${row.status}</td>
    <td>${row.totalGbp == null ? "n/a" : money(row.totalGbp)}</td>
    <td>${row.providerLabel}</td>
  </tr>`).join("") || `<tr><td colspan="5">No runs yet.</td></tr>`;
}

async function loadEval() {
  try {
    const result = await api("/api/eval");
    $("evalMeta").textContent = `${result.providerLabel} · model ${result.modelName} · ${result.ranAt}`;
    $("evalMetrics").innerHTML = [
      ["Cases passed", `${result.passed}/${result.total}`],
      ["Pass rate", `${Math.round(result.passRate * 100)}%`],
      ["Median latency", `${result.medianLatencyMs} ms`],
      ["Recovered faults", `${result.recoveredFaults}/${result.faultCases}`],
      ["Final field accuracy", result.fieldAccuracy == null ? "n/a" : `${Math.round(result.fieldAccuracy * 100)}%`],
      ["Raw LLM field accuracy", result.rawLlmFieldAccuracy == null ? "n/a" : `${Math.round(result.rawLlmFieldAccuracy * 100)}%`],
      ["Regex baseline accuracy", result.regexFieldAccuracy == null ? "n/a" : `${Math.round(result.regexFieldAccuracy * 100)}%`],
      ["Sizing accuracy", result.sizingAccuracy == null ? "n/a" : `${Math.round(result.sizingAccuracy * 100)}%`],
      ["Fallback used", result.fallbackRate == null ? "n/a" : `${Math.round(result.fallbackRate * 100)}%`],
    ].map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join("");
    $("evalBody").innerHTML = result.cases.map((item) => `<tr>
      <td>${item.id}</td><td>${item.kind}</td><td>${item.pass ? "pass" : "fail"}</td>
      <td>${item.latencyMs} ms</td><td>${item.note}</td>
    </tr>`).join("");
  } catch (error) {
    $("evalMeta").textContent = error.message;
  }
}

async function boot() {
  const health = await api("/api/health");
  $("providerLabel").textContent = health.providerLabel;
  $("providerModel").textContent = health.testProvider
    ? `${health.modelName}. This is not real LLM output.`
    : health.modelName;
  $("standardsNote").textContent = health.standardsNote;
  const samples = await api("/api/samples");
  $("samples").innerHTML = samples.map((sample) =>
    `<button data-sample="${sample.id}" title="${sample.summary}">${sample.title}</button>`
  ).join("");
  $("samples").addEventListener("click", (event) => {
    const id = event.target.dataset?.sample;
    const sample = samples.find((item) => item.id === id);
    if (sample) $("rfqText").value = sample.text;
    $("charCount").textContent = `${$("rfqText").value.length} / 4000`;
  });
}

document.querySelectorAll(".nav").forEach((button) => {
  button.addEventListener("click", () => setView(button.dataset.view));
});
$("rfqText").addEventListener("input", () => {
  $("charCount").textContent = `${$("rfqText").value.length} / 4000`;
});
$("runBtn").addEventListener("click", startRun);
$("clearBtn").addEventListener("click", () => {
  $("rfqText").value = "";
  $("charCount").textContent = "0 / 4000";
});
$("approveBtn").addEventListener("click", () => decide("approved"));
$("rejectBtn").addEventListener("click", () => decide("rejected"));
$("historyBody").addEventListener("click", async (event) => {
  const id = event.target.dataset?.run;
  if (!id) return;
  state.runId = id;
  setView("desk");
  await refreshRun();
});

renderPipeline([]);
boot().catch((error) => {
  $("providerLabel").textContent = "Unavailable";
  $("formError").hidden = false;
  $("formError").textContent = error.message;
});
