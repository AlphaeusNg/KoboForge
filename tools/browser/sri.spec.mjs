import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import { RUNTIME_DEPENDENCIES } from "../../js/runtime-dependencies.js";

const { jszip, mammoth } = RUNTIME_DEPENDENCIES;
const cdnScripts = [
  [jszip, "../../node_modules/jszip/dist/jszip.min.js"],
  [mammoth, "../../node_modules/mammoth/mammoth.browser.min.js"],
];

test.beforeEach(async ({ page }) => {
  await page.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({ contentType: "text/css", body: "" }));
  await page.route("https://alphaeusng.github.io/js/kofi-support.js?*", (route) =>
    route.fulfill({ contentType: "application/javascript", body: "" }));
  for (const [dependency, path] of cdnScripts) {
    await page.route(dependency.url, (route) => route.fulfill({
      path: fileURLToPath(new URL(path, import.meta.url)),
      contentType: "application/javascript",
      headers: { "access-control-allow-origin": "*" },
    }));
  }
});

function collectBrowserErrors(page) {
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  return { consoleErrors, pageErrors };
}

test("loads integrity-protected scripts to import DOCX and export EPUB", async ({ page }) => {
  const { consoleErrors, pageErrors } = collectBrowserErrors(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles(
    fileURLToPath(new URL("../fixtures/numbers-13-15-outline-slim.docx", import.meta.url)),
  );
  await expect(page.locator("#status")).toContainText("DOCX ready · editable · Kobo Libra Colour");

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.epub$/);
  const archive = await JSZip.loadAsync(await readFile(await download.path()));
  expect(archive.file("OEBPS/content.opf")).toBeTruthy();

  for (const { globalName, integrity } of [jszip, mammoth]) {
    const script = page.locator(`script[data-koboforge-dependency="${globalName}"]`);
    await expect(script).toHaveAttribute("integrity", integrity);
    await expect(script).toHaveAttribute("crossorigin", "anonymous");
    expect(await page.evaluate((name) => Boolean(window[name]), globalName)).toBe(true);
  }
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("rejects a tampered hash and retries successfully with the correct hash", async ({ page }) => {
  const { consoleErrors, pageErrors } = collectBrowserErrors(page);
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { createScriptDependencyLoader, RUNTIME_DEPENDENCIES } =
      await import("/js/runtime-dependencies.js");
    const dependency = RUNTIME_DEPENDENCIES.mammoth;
    const loadDependency = createScriptDependencyLoader();
    const mammothInitiallyMissing = typeof window.mammoth === "undefined";

    let rejection;
    try {
      await loadDependency({ ...dependency, integrity: "sha384-" + "A".repeat(64) });
    } catch (error) {
      rejection = { name: error.name, message: error.message };
    }
    const mammothStillMissing = typeof window.mammoth === "undefined";
    const loaded = await loadDependency(dependency);
    return {
      rejection,
      mammothInitiallyMissing,
      mammothStillMissing,
      mammothLoaded: loaded === window.mammoth && typeof loaded?.convertToHtml === "function",
    };
  });

  expect(result).toEqual({
    rejection: {
      name: "RuntimeDependencyError",
      message: "DOCX converter could not load. Check your connection, then try again.",
    },
    mammothInitiallyMissing: true,
    mammothStillMissing: true,
    mammothLoaded: true,
  });
  expect(consoleErrors).toEqual([expect.stringMatching(/valid digest.*integrity/i)]);
  expect(pageErrors).toEqual([]);
});
