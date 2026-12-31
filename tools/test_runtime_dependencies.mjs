import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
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

for (const dependency of Object.values(RUNTIME_DEPENDENCIES)) {
  equal(
    typeof dependency.integrity === "string" && dependency.integrity.startsWith("sha384-"),
    true,
    `${dependency.label} should declare SHA-384 integrity`,
  );
}

const { pdfjs } = RUNTIME_DEPENDENCIES;
assert.match(pdfjs.workerIntegrity, /^sha384-/);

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

const bundles = new Map();
for (const source of [pdfjs.url, pdfjs.workerUrl]) {
  const filename = source.split("/").pop();
  bundles.set(source, await readFile(new URL(`../node_modules/pdfjs-dist/build/${filename}`, import.meta.url)));
}

function verifiedLoader({ tamper, ...overrides } = {}) {
  const requests = [];
  const imports = [];
  const blobs = new Map();
  const revoked = [];
  const load = createModuleDependencyLoader({
    fetchFn(url, options) {
      requests.push(url);
      assert.deepEqual(options, { mode: "cors", credentials: "omit" });
      const body = bundles.get(url.split("?")[0]);
      assert.ok(body);
      return new Response(url === tamper ? Buffer.concat([body, Buffer.from("//")]) : body);
    },
    digestFn: webcrypto.subtle.digest.bind(webcrypto.subtle),
    createObjectURLFn(blob) {
      const url = `blob:test-${blobs.size}`;
      blobs.set(url, blob);
      return url;
    },
    revokeObjectURLFn: (url) => revoked.push(url),
    importFn(url) {
      imports.push(url);
      return { GlobalWorkerOptions: {} };
    },
    ...overrides,
  });
  return { load, requests, imports, blobs, revoked };
}

for (const tamper of [pdfjs.url, pdfjs.workerUrl]) {
  const { load, requests, imports, blobs, revoked } = verifiedLoader({ tamper });
  const failed = load(pdfjs);
  equal(load(pdfjs), failed, "verification should be shared");
  await rejects(failed, (error) => error instanceof RuntimeDependencyError
    && error.cause.message === `Integrity mismatch for ${tamper}`, "reject altered bytes");
  equal(imports.length, 0, "neither file may be executed before both hashes match");
  const retry = load(pdfjs);
  equal(retry !== failed, true, "tamper should evict the attempt");
  const module = await retry;
  assert.deepEqual(requests, [pdfjs.url, pdfjs.workerUrl, pdfjs.url + "?retry=1", pdfjs.workerUrl + "?retry=1"]);
  assert.deepEqual(imports, ["blob:test-0"]);
  assert.deepEqual(revoked, ["blob:test-0"]);
  equal(module.GlobalWorkerOptions.workerSrc, "blob:test-1", "retain the verified worker");
  for (const [url, source] of [[imports[0], pdfjs.url], [module.GlobalWorkerOptions.workerSrc, pdfjs.workerUrl]]) {
    equal(blobs.get(url).type, "text/javascript", "use JavaScript blobs");
    assert.deepEqual(Buffer.from(await blobs.get(url).arrayBuffer()), bundles.get(source));
  }
}

{
  let expireFetch;
  const { load, imports } = verifiedLoader({
    fetchFn: () => new Promise(() => {}),
    setTimeoutFn(callback, delay) {
      equal(delay, 12000, "timeout covers the fetch");
      expireFetch = callback;
    },
    clearTimeoutFn() {},
  });
  const first = load(pdfjs);
  expireFetch();
  await rejects(first, (error) => error instanceof RuntimeDependencyError
    && error.cause.message === "Timed out after 12000 ms", "reject stalled fetch");
  const retry = load(pdfjs);
  equal(retry !== first, true, "stalled fetch must be evicted");
  expireFetch();
  await rejects(retry, RuntimeDependencyError, "retry has its own timeout");
  equal(imports.length, 0, "stalled fetch must not import");
}

{
  let expireImport;
  let finishImport;
  let signalImport;
  const started = new Promise((resolve) => { signalImport = resolve; });
  const { load, revoked, blobs } = verifiedLoader({
    setTimeoutFn(callback) { expireImport = callback; },
    clearTimeoutFn() {},
    importFn: () => new Promise((resolve) => {
      finishImport = resolve;
      signalImport();
    }),
  });
  const loading = load(pdfjs);
  await started;
  expireImport();
  await rejects(loading, RuntimeDependencyError, "timeout covers verified import");
  assert.deepEqual(revoked, ["blob:test-0"]);
  const late = { GlobalWorkerOptions: {} };
  finishImport(late);
  await new Promise((resolve) => setImmediate(resolve));
  equal(blobs.size, 1, "late import cannot create a worker URL");
  equal(late.GlobalWorkerOptions.workerSrc, undefined, "late import cannot configure a worker");
}

for (const overrides of [
  { fetchFn: () => new Response(null, { status: 503 }) },
  { fetchFn: () => Promise.reject(new Error("offline")) },
  { digestFn: null },
  { importFn: () => Promise.reject(new Error("import failed")) },
  { importFn: () => ({}) },
]) {
  const { load, revoked } = verifiedLoader(overrides);
  await rejects(load(pdfjs), RuntimeDependencyError, "verified loader should wrap failures");
  assert.deepEqual(revoked, overrides.importFn ? ["blob:test-0"] : []);
}

console.log(`Runtime dependency tests passed (${assertions} assertions).`);
