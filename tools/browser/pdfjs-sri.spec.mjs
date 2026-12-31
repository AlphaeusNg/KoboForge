import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { RUNTIME_DEPENDENCIES } from "../../js/runtime-dependencies.js";

const { url, workerUrl } = RUNTIME_DEPENDENCIES.pdfjs;
const pdf = fileURLToPath(new URL("../fixtures/real-documents/Numbers 20-21 Sermon Outline.pdf", import.meta.url));
const failure = "PDF converter could not load. Check your connection, then try again.";

async function openPdf(page, tamper) {
  await page.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({ contentType: "text/css", body: "" }));
  await page.route("https://alphaeusng.github.io/js/kofi-support.js?*", (route) =>
    route.fulfill({ contentType: "application/javascript", body: "" }));
  for (const source of [url, workerUrl]) {
    const filename = source.split("/").pop();
    const body = await readFile(new URL(`../../node_modules/pdfjs-dist/build/${filename}`, import.meta.url));
    let corrupt = source === tamper;
    await page.route((request) => request.origin + request.pathname === source, (route) => {
      const bytes = corrupt ? Buffer.concat([body, Buffer.from("\n// tampered")]) : body;
      corrupt = false;
      return route.fulfill({
        contentType: "application/javascript",
        headers: { "access-control-allow-origin": "*" },
        body: bytes,
      });
    });
  }
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles(pdf);
}

test("verified PDF.js converts a real PDF with a blob worker", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(() => {
    window.workerUrls = [];
    window.Worker = class extends Worker {
      constructor(source, options) {
        super(source, options);
        window.workerUrls.push(String(source));
      }
    };
  });
  await openPdf(page);
  await expect(page.locator("#status")).toContainText("PDF ready");
  expect(await page.evaluate(() => window.workerUrls)).toContainEqual(expect.stringMatching(/^blob:/));
  expect(errors).toEqual([]);
});

for (const [name, source] of [["module", url], ["worker", workerUrl]]) {
  test(`rejects tampered PDF.js ${name} and recovers on retry`, async ({ page }) => {
    await openPdf(page, source);
    await expect(page.locator("#status")).toHaveText(failure);
    await page.locator("#fileInput").setInputFiles(pdf);
    await expect(page.locator("#status")).toContainText("PDF ready");
  });
}
