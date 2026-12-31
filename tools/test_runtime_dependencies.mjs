import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  RUNTIME_DEPENDENCIES,
  RuntimeDependencyError,
  createModuleDependencyLoader,
  createScriptDependencyLoader,
} from "../js/runtime-dependencies.js";

let assertions = 0;

function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  assertions += 1;
}

async function rejects(promise, pattern, message) {
  await assert.rejects(promise, pattern, message);
  assertions += 1;
}

for (const dependency of Object.values(RUNTIME_DEPENDENCIES).filter(({ globalName }) => globalName)) {
  equal(
    typeof dependency.integrity === "string" && dependency.integrity.startsWith("sha384-"),
    true,
    `${dependency.globalName} should declare SHA-384 integrity`,
  );
}

const dom = new JSDOM("<!doctype html><head></head><body></body>", {
  url: "https://example.test/KoboForge/",
});
const loadScriptDependency = createScriptDependencyLoader({
  documentRef: dom.window.document,
  globalRef: dom.window,
});
const docxDependency = {
  ...RUNTIME_DEPENDENCIES.mammoth,
  url: "https://cdn.example.test/mammoth.js",
};

const firstDocxLoad = loadScriptDependency(docxDependency);
const duplicateDocxLoad = loadScriptDependency(docxDependency);
equal(firstDocxLoad, duplicateDocxLoad, "concurrent script requests should share one promise");
equal(dom.window.document.scripts.length, 1, "concurrent requests should append one script");

const docxScript = dom.window.document.scripts[0];
equal(docxScript.integrity, docxDependency.integrity, "script should copy the declared integrity");
equal(docxScript.crossOrigin, "anonymous", "integrity-protected script should use anonymous CORS");

const mammoth = { convertToHtml() {} };
dom.window.mammoth = mammoth;
docxScript.dispatchEvent(new dom.window.Event("load"));
equal(await firstDocxLoad, mammoth, "script load should resolve the declared global");
equal(
  await loadScriptDependency(docxDependency),
  mammoth,
  "an available global should resolve without another request",
);
equal(dom.window.document.scripts.length, 1, "resolved globals should not append another script");

const zipDependency = {
  globalName: "JSZip",
  label: "EPUB packaging tools",
  url: "https://cdn.example.test/jszip.js",
};
const failedZipLoad = loadScriptDependency(zipDependency);
const failedScript = [...dom.window.document.scripts].at(-1);
failedScript.dispatchEvent(new dom.window.Event("error"));
await rejects(
  failedZipLoad,
  (error) =>
    error instanceof RuntimeDependencyError
    && error.message === "EPUB packaging tools could not load. Check your connection, then try again.",
  "script errors should become actionable dependency failures",
);
equal(failedScript.isConnected, false, "failed scripts should be removed before retry");

const retryZipLoad = loadScriptDependency(zipDependency);
const retryScript = [...dom.window.document.scripts].at(-1);
equal(retryScript === failedScript, false, "retry should append a fresh script");
const JSZip = function JSZip() {};
dom.window.JSZip = JSZip;
retryScript.dispatchEvent(new dom.window.Event("load"));
equal(await retryZipLoad, JSZip, "a retry should resolve after the CDN recovers");

let importAttempts = 0;
let rejectPdfImport;
const loadModuleDependency = createModuleDependencyLoader({
  importFn: async () => {
    importAttempts += 1;
    if (importAttempts === 1) {
      return new Promise((resolve, reject) => {
        rejectPdfImport = reject;
      });
    }
    return { GlobalWorkerOptions: {} };
  },
});
const pdfDependency = {
  key: "pdfjs",
  label: "PDF converter",
  url: "https://cdn.example.test/pdf.mjs",
};
const firstPdfLoad = loadModuleDependency(pdfDependency);
const duplicatePdfLoad = loadModuleDependency(pdfDependency);
equal(firstPdfLoad, duplicatePdfLoad, "concurrent module requests should share one import");
rejectPdfImport(new Error("network unavailable"));
await rejects(
  firstPdfLoad,
  (error) => error instanceof RuntimeDependencyError && error.cause?.message === "network unavailable",
  "module failures should preserve their cause while exposing a safe message",
);
const pdfModule = await loadModuleDependency(pdfDependency);
equal(importAttempts, 2, "module failure should clear the cached promise for retry");
equal(typeof pdfModule.GlobalWorkerOptions, "object", "module retry should return the dependency");

const timers = new Map();
const urls = [];
const loadStalled = createModuleDependencyLoader({
  setTimeoutFn(callback, delay) {
    timers.set(callback, delay);
    return callback;
  },
  clearTimeoutFn: (id) => timers.delete(id),
  importFn(url) {
    urls.push(url);
    return urls.length === 1 ? new Promise(() => {}) : pdfModule;
  },
});
const stalled = loadStalled(pdfDependency);
equal(loadStalled(pdfDependency), stalled, "a stalled import should still be shared");
equal(timers.size, 1, "module loading must schedule a timeout before waiting for the CDN");
const [[expire, delay]] = timers;
equal(delay, 12000, "modules should use the script timeout");
expire();
await rejects(
  Promise.race([stalled, new Promise((_, reject) => {
    setImmediate(() => reject(new Error("timeout did not settle the import")));
  })]),
  (error) => error instanceof RuntimeDependencyError
    && error.message === "PDF converter could not load. Check your connection, then try again."
    && error.cause?.message === "Timed out after 12000 ms",
  "a stalled module should reject with an actionable timeout",
);
equal(timers.size, 0, "timeout should clear the timer");
const recovered = loadStalled(pdfDependency);
equal(recovered !== stalled, true, "timeout should evict the pending promise");
equal(await recovered, pdfModule, "retry should succeed while the first import remains stalled");
equal(urls[0], pdfDependency.url, "first import should keep the original URL");
equal(urls[1], pdfDependency.url + "?retry=1", "retry should bypass the browser module cache");
equal(loadStalled(pdfDependency), recovered, "successful retries should stay cached");
equal(timers.size, 0, "success should clear the timer");

const tagged = { ...pdfDependency, url: pdfDependency.url + "?v=1#section" };
const attempts = [];
let rejectLate;
const loadTagged = createModuleDependencyLoader({
  importFn(url) {
    attempts.push(url);
    if (attempts.length === 1) throw new Error("sync failure");
    if (attempts.length === 2) return Promise.reject(new Error("async failure"));
    if (attempts.length === 3) return new Promise((_, reject) => { rejectLate = reject; });
    return pdfModule;
  },
});
await rejects(loadTagged(tagged), RuntimeDependencyError, "synchronous failure should allow retry");
await rejects(loadTagged(tagged), RuntimeDependencyError, "async failure should allow retry");
await rejects(loadTagged(tagged, { timeoutMs: 1 }), RuntimeDependencyError, "retry can time out");
const latest = loadTagged(tagged);
equal(await latest, pdfModule, "a later retry should recover");
equal(attempts[3], pdfDependency.url + "?v=1&retry=3#section", "preserve query and fragment");
rejectLate(new Error("late failure"));
await new Promise((resolve) => setImmediate(resolve));
equal(loadTagged(tagged), latest, "late failure must not evict the successful retry");

console.log(`Runtime dependency tests passed (${assertions} assertions).`);
