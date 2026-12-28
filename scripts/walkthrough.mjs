import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";

const outDir = "/tmp/cabledesk-walkthrough";
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: outDir, size: { width: 1440, height: 900 } },
});
const page = await context.newPage();
const marks = [];
const started = Date.now();
const mark = (label) => marks.push({ t: (Date.now() - started) / 1000, label });

await page.goto("http://127.0.0.1:8787", { waitUntil: "networkidle" });
mark("open");
await page.waitForTimeout(2500);

await page.getByRole("button", { name: "Workshop lighting" }).click();
mark("sample");
await page.waitForTimeout(2000);
await page.screenshot({ path: "/opt/cursor/artifacts/cabledesk_desk_pipeline_fixed.png", fullPage: false });

async function waitForRun() {
  await page.waitForFunction(() => (document.getElementById("runStatus")?.textContent || "") === "running", null, { timeout: 15000 });
  await page.waitForFunction(() => {
    const status = document.getElementById("runStatus")?.textContent || "";
    return ["approved", "awaiting approval", "failed", "blocked"].includes(status);
  }, null, { timeout: 120000 });
}

await page.getByRole("button", { name: "Run the desk" }).click();
mark("run");
await waitForRun();
mark("quoted");
if (!(await page.locator("#formError").isHidden())) {
  throw new Error(`Desk showed an error after the quote: ${await page.locator("#formError").textContent()}`);
}
await page.waitForTimeout(2000);
await page.locator("#trace").evaluate((node) => { node.scrollTop = node.scrollHeight; });
await page.waitForTimeout(2500);
await page.locator("#quotePanel").scrollIntoViewIfNeeded();
await page.screenshot({ path: "/opt/cursor/artifacts/cabledesk_quote_note_trace.png", fullPage: true });
await page.waitForTimeout(6000);

await page.evaluate(() => window.scrollTo(0, 0));
await page.getByRole("button", { name: "Clear" }).click();
await page.getByRole("button", { name: "Workshop lighting" }).click();
await page.locator("#faultTamper").check();
mark("fault");
await page.waitForTimeout(1500);
await page.getByRole("button", { name: "Run the desk" }).click();
await waitForRun();
mark("recovered");
await page.locator("#trace").evaluate((node) => { node.scrollTop = 0; });
await page.waitForTimeout(2000);
await page.locator("#trace").evaluate((node) => { node.scrollTop = node.scrollHeight; });
await page.waitForTimeout(5000);

await page.evaluate(() => window.scrollTo(0, 0));
await page.getByRole("button", { name: "High value yard order" }).click();
await page.locator("#faultTamper").uncheck();
await page.waitForTimeout(1500);
await page.getByRole("button", { name: "Run the desk" }).click();
await waitForRun();
mark("approval");
if (await page.locator("#quotePanel").isVisible()) {
  await page.locator("#quotePanel").scrollIntoViewIfNeeded();
}
await page.screenshot({ path: "/opt/cursor/artifacts/cabledesk_approval_review.png", fullPage: true });
await page.waitForTimeout(5000);
if (await page.locator("#approveBtn").isVisible()) {
  await page.getByRole("button", { name: "Approve quote" }).click();
  await page.waitForTimeout(2500);
}

await page.evaluate(() => window.scrollTo(0, 0));
await page.getByRole("button", { name: "Run history" }).click();
mark("history");
await page.waitForTimeout(4000);

await page.getByRole("button", { name: "Reliability" }).click();
mark("eval");
await page.waitForTimeout(2500);
await page.screenshot({ path: "/opt/cursor/artifacts/cabledesk_reliability_split.png", fullPage: false });
await page.waitForTimeout(6000);
mark("end");

const video = page.video();
await context.close();
await browser.close();
const videoPath = await video.path();
console.log(JSON.stringify({ videoPath, marks }, null, 2));
