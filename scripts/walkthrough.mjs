import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const baseUrl = process.env.CABLEDESK_WALKTHROUGH_URL ?? "https://cabledesk.kazybekkhairulla.workers.dev";
const outDir = "/tmp/cabledesk-walkthrough";
const artifactDir = "/opt/cursor/artifacts";
await mkdir(outDir, { recursive: true });
await mkdir(artifactDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: outDir, size: { width: 1440, height: 900 } },
});
const page = await context.newPage();
const started = Date.now();
const scenes = [];

function now() {
  return (Date.now() - started) / 1000;
}

async function hold(seconds) {
  await page.waitForTimeout(seconds * 1000);
}

async function scene(id, caption, holdSeconds, assertVisible) {
  await assertVisible();
  const start = now();
  await hold(holdSeconds);
  scenes.push({ id, caption, start, end: now() });
}

async function waitForRun() {
  await page.waitForFunction(() => (document.getElementById("runStatus")?.textContent || "") === "running", null, { timeout: 15000 });
  await page.waitForFunction(() => {
    const status = document.getElementById("runStatus")?.textContent || "";
    return ["approved", "awaiting approval", "failed", "blocked"].includes(status);
  }, null, { timeout: 120000 });
  const error = page.locator("#formError");
  if (!(await error.isHidden())) {
    throw new Error(`Desk showed an error: ${await error.textContent()}`);
  }
}

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.waitForFunction(() => (document.getElementById("providerModel")?.textContent || "").includes("llama-3.3-70b"));
await page.evaluate(() => window.scrollTo(0, 0));
await page.screenshot({ path: `${artifactDir}/cabledesk_live_desk_final.png`, fullPage: false });

await scene(
  "desk",
  "CableDesk is live on Workers AI with llama-3.3-70b. The desk turns a cable RFQ into a checked quote.",
  12,
  async () => {
    await page.locator("#view-desk h1").scrollIntoViewIfNeeded();
    const model = await page.locator("#providerModel").textContent();
    if (!model?.includes("@cf/meta/llama-3.3-70b-instruct-fp8-fast")) throw new Error(`Unexpected model label: ${model}`);
  },
);

await scene(
  "architecture",
  "Architecture: planner, intake, critic, engineering tools, costing, scheduling, commercial note, and an independent auditor.",
  12,
  async () => {
    await page.locator("#view-desk .lede").scrollIntoViewIfNeeded();
    const lede = await page.locator("#view-desk .lede").textContent();
    if (!lede?.includes("independent auditor")) throw new Error("Architecture lede is not visible");
  },
);

await page.getByRole("button", { name: "Workshop lighting" }).click();
await page.locator("#faultTamper").check();
await scene(
  "request",
  "The workshop lighting request is loaded, with a demo fault that tampers the quote total.",
  10,
  async () => {
    await page.locator("#faultTamper").scrollIntoViewIfNeeded();
    const text = await page.locator("#rfqText").inputValue();
    if (!text.includes("40 m of 3 core 2.5 mm2")) throw new Error("Lighting request is not in the form");
    if (!(await page.locator("#faultTamper").isChecked())) throw new Error("Tamper fault is not checked");
    if (!(await page.locator("#faultTamper").isVisible())) throw new Error("Tamper fault checkbox is not on screen");
  },
);

await page.locator("#trace").scrollIntoViewIfNeeded();
await page.getByRole("button", { name: "Run the desk" }).click();
await page.waitForFunction(() => (document.getElementById("runStatus")?.textContent || "") === "running", null, { timeout: 15000 });
const traceStart = now();
await waitForRun();
const status = await page.locator("#runStatus").textContent();
if (status !== "approved") throw new Error(`Lighting run ended as ${status}`);
scenes.push({
  id: "trace",
  caption: "The live agent trace records each step while the lighting request runs.",
  start: traceStart,
  end: now(),
});

await page.locator("#trace").evaluate((node) => { node.scrollTop = node.scrollHeight; });
await scene(
  "recovery",
  "Fault recovery: the auditor found the tampered total and corrected the quote before release.",
  12,
  async () => {
    await page.locator("#trace").scrollIntoViewIfNeeded();
    const trace = await page.locator("#trace").innerText();
    if (!/auditor/i.test(trace) || !/correct/i.test(trace)) throw new Error(`Trace does not show auditor correction: ${trace.slice(0, 400)}`);
  },
);

await page.locator("#quotePanel").scrollIntoViewIfNeeded();
const quoteText = await page.locator("#quoteBody").innerText();
await page.screenshot({ path: `${artifactDir}/cabledesk_live_quote_final.png`, fullPage: false });
await scene(
  "quote",
  "The checked quote shows 40 m, 2.5 mm2, and total £66.55.",
  14,
  async () => {
    await page.locator("#quotePanel").scrollIntoViewIfNeeded();
    const text = await page.locator("#quoteBody").innerText();
    if (!text.includes("40 m") || !text.includes("2.5 mm2") || !text.includes("£66.55")) {
      throw new Error(`Quote text did not match the expected figures: ${text.slice(0, 500)}`);
    }
    if (!text.includes("The auditor corrected a figure before release.")) {
      throw new Error("Quote does not show the auditor correction");
    }
  },
);

await page.evaluate(() => window.scrollTo(0, 0));
await page.getByRole("button", { name: "Clear" }).click();
await page.locator("#faultTamper").uncheck();
await page.getByRole("button", { name: "High value yard order" }).click();
await page.locator("#trace").scrollIntoViewIfNeeded();
await page.getByRole("button", { name: "Run the desk" }).click();
await page.waitForFunction(() => (document.getElementById("runStatus")?.textContent || "") === "running", null, { timeout: 15000 });
const approvalTraceStart = now();
await waitForRun();
scenes.push({
  id: "approval-trace",
  caption: "The high value yard order runs through the same agent trace.",
  start: approvalTraceStart,
  end: now(),
});
const approvalStatus = await page.locator("#runStatus").textContent();
if (approvalStatus !== "awaiting approval") throw new Error(`High value run ended as ${approvalStatus}`);
await page.locator("#approvalBox").scrollIntoViewIfNeeded();
await page.screenshot({ path: `${artifactDir}/cabledesk_live_approval_final.png`, fullPage: false });
await scene(
  "approval",
  "The high value yard order is held for human approval. The approval step is on screen.",
  12,
  async () => {
    await page.locator("#approvalBox").scrollIntoViewIfNeeded();
    if (!(await page.locator("#approvalBox").isVisible())) throw new Error("Approval box is hidden");
    const reasons = await page.locator("#approvalReasons").innerText();
    if (!/5000|approval threshold/i.test(reasons)) throw new Error(`Approval reasons were: ${reasons}`);
  },
);

await page.getByRole("button", { name: "Approve quote" }).click();
await page.waitForFunction(() => (document.getElementById("runStatus")?.textContent || "") === "approved", null, { timeout: 15000 });
await scene(
  "approved",
  "A person approves the quote. The run status changes to approved.",
  8,
  async () => {
    await page.locator("#runStatus").scrollIntoViewIfNeeded();
    const current = await page.locator("#runStatus").textContent();
    if (current !== "approved") throw new Error(`Status after approval is ${current}`);
  },
);

await page.getByRole("button", { name: "Reliability" }).click();
await page.waitForFunction(() => (document.getElementById("evalMetrics")?.textContent || "").includes("37/38"));
await page.locator("#evalMetrics").scrollIntoViewIfNeeded();
await page.screenshot({ path: `${artifactDir}/cabledesk_live_reliability_final.png`, fullPage: false });
await scene(
  "reliability",
  "Reliability shows the live eval: 37/38 passed, raw and final field accuracy 100%, sizing accuracy 100%.",
  14,
  async () => {
    await page.locator("#evalMetrics").scrollIntoViewIfNeeded();
    const metrics = await page.locator("#evalMetrics").innerText();
    const meta = await page.locator("#evalMeta").innerText();
    if (!meta.includes("@cf/meta/llama-3.3-70b-instruct-fp8-fast")) throw new Error(`Eval model line: ${meta}`);
    if (!metrics.includes("37/38") || !metrics.includes("100%")) throw new Error(`Eval metrics: ${metrics}`);
  },
);

await page.locator("#evalBody").scrollIntoViewIfNeeded();
await scene(
  "reliability-miss",
  "The one miss is fault-rate-limit. The quote finished, and the harness marked the fault as not recovered.",
  12,
  async () => {
    const row = page.locator("#evalBody tr", { hasText: "fault-rate-limit" });
    await row.scrollIntoViewIfNeeded();
    const text = await row.innerText();
    if (!text.includes("fail") || !text.includes("fault was not recovered")) throw new Error(`Miss row: ${text}`);
  },
);

const video = page.video();
await context.close();
await browser.close();
const videoPath = await video.path();
await writeFile(`${outDir}/scenes.json`, JSON.stringify({ videoPath, quoteText, scenes }, null, 2));
console.log(JSON.stringify({ videoPath, scenes }, null, 2));
