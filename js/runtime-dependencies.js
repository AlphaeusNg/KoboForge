export const RUNTIME_DEPENDENCIES = Object.freeze({
  jszip: Object.freeze({
    globalName: "JSZip",
    label: "EPUB packaging tools",
    url: "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
    integrity: "sha384-+mbV2IY1Zk/X1p/nWllGySJSUN8uMs+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG",
  }),
  mammoth: Object.freeze({
    globalName: "mammoth",
    label: "DOCX converter",
    url: "https://unpkg.com/mammoth@1.12.3/mammoth.browser.min.js",
    integrity: "sha384-xqNXvcKbEqifokHcBnB0H32p+OQchhD/T/xJGWCMAW5fC0c0MBf9atO3weoPCT84",
  }),
  pdfjs: Object.freeze({
    key: "pdfjs",
    integrity: "sha384-iFreJLYJz3yZXDcGivJRXeHAo/NHOLP/QIK1neoV/fI0muPBJGNUhorvDzwNiIF/",
    workerIntegrity: "sha384-TP/IyAALg2YIe4jQVEJ6WwbztilE5pDhTVEmz5gPXnu3JwDPws/1dWcJwLnX/+GJ",
    label: "PDF converter",
    url: "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/build/pdf.min.mjs",
    workerUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/build/pdf.worker.min.mjs",
  }),
});

export class RuntimeDependencyError extends Error {
  constructor(label, cause) {
    super(`${label} could not load. Check your connection, then try again.`);
    this.name = "RuntimeDependencyError";
    if (cause !== undefined) this.cause = cause;
  }
}

const DEFAULT_TIMEOUT_MS = 12000;

export function createScriptDependencyLoader({
  documentRef = globalThis.document,
  globalRef = globalThis.window || globalThis,
  setTimeoutFn = globalThis.setTimeout,
  clearTimeoutFn = globalThis.clearTimeout,
} = {}) {
  const pending = new Map();

  return function loadScriptDependency(dependency, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const { globalName, integrity, label, url } = dependency || {};
    if (!documentRef || !globalName || !label || !url) {
      return Promise.reject(new TypeError("Invalid script dependency descriptor"));
    }
    if (globalRef[globalName]) return Promise.resolve(globalRef[globalName]);
    if (pending.has(globalName)) return pending.get(globalName);

    const script = documentRef.createElement("script");
    if (integrity) {
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
    }
    script.src = url;
    script.async = true;
    script.dataset.koboforgeDependency = globalName;

    let timerId;
    const promise = new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeoutFn(timerId);
        script.removeEventListener("load", handleLoad);
        script.removeEventListener("error", handleError);
      };
      const fail = (cause) => {
        cleanup();
        reject(new RuntimeDependencyError(label, cause));
      };
      const handleLoad = () => {
        if (!globalRef[globalName]) {
          fail(new Error(`${globalName} was unavailable after its script loaded`));
          return;
        }
        cleanup();
        resolve(globalRef[globalName]);
      };
      const handleError = () => fail(new Error(`Failed to fetch ${url}`));

      script.addEventListener("load", handleLoad, { once: true });
      script.addEventListener("error", handleError, { once: true });
      timerId = setTimeoutFn(
        () => fail(new Error(`Timed out after ${timeoutMs} ms`)),
        timeoutMs,
      );
      (documentRef.head || documentRef.documentElement).appendChild(script);
    });

    pending.set(globalName, promise);
    promise.then(
      () => {},
      () => {
        if (pending.get(globalName) === promise) pending.delete(globalName);
        script.remove();
      },
    );
    return promise;
  };
}

export function createModuleDependencyLoader({
  importFn = (url) => import(url),
  fetchFn = globalThis.fetch?.bind(globalThis),
  digestFn = globalThis.crypto?.subtle?.digest?.bind(globalThis.crypto.subtle),
  createObjectURLFn = (blob) => URL.createObjectURL(blob),
  revokeObjectURLFn = (url) => URL.revokeObjectURL(url),
  setTimeoutFn = globalThis.setTimeout,
  clearTimeoutFn = globalThis.clearTimeout,
} = {}) {
  const pending = new Map();
  const retries = new Map();

  return function loadModuleDependency(dependency, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const { key, label, url } = dependency || {};
    if (!key || !label || !url) {
      return Promise.reject(new TypeError("Invalid module dependency descriptor"));
    }
    if (pending.has(key)) return pending.get(key);

    const retry = retries.get(key) || 0;
    function retryUrl(source) {
      if (!retry) return source;
      const hash = source.indexOf("#");
      const base = hash < 0 ? source : source.slice(0, hash);
      const fragment = source.slice(base.length);
      return `${base}${base.includes("?") ? "&" : "?"}retry=${retry}${fragment}`;
    }

    async function verifiedBytes(source, integrity) {
      if (!source || !integrity || !digestFn) throw new Error("Cannot verify module integrity");
      const response = await fetchFn(retryUrl(source), { mode: "cors", credentials: "omit" });
      if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${source}`);
      const bytes = await response.arrayBuffer();
      const digest = await digestFn("SHA-384", bytes);
      const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
      if (integrity !== `sha384-${hash}`) throw new Error(`Integrity mismatch for ${source}`);
      return bytes;
    }

    const scriptUrl = (bytes) => createObjectURLFn(new Blob([bytes], { type: "text/javascript" }));
    let expired = false;
    let moduleUrl;
    let timerId;
    async function load() {
      const { integrity, workerUrl, workerIntegrity } = dependency;
      if (integrity === undefined && workerIntegrity === undefined) return importFn(retryUrl(url));

      const [moduleBytes, workerBytes] = await Promise.all([
        verifiedBytes(url, integrity),
        verifiedBytes(workerUrl, workerIntegrity),
      ]);
      if (expired) return;
      moduleUrl = scriptUrl(moduleBytes);
      const module = await importFn(moduleUrl);
      if (expired) return;
      if (!module.GlobalWorkerOptions) throw new Error("Missing GlobalWorkerOptions");
      const workerSrc = scriptUrl(workerBytes);
      try {
        // PDF.js can start new workers throughout the session.
        module.GlobalWorkerOptions.workerSrc = workerSrc;
      } catch (error) {
        revokeObjectURLFn(workerSrc);
        throw error;
      }
      return module;
    }

    const promise = new Promise((resolve, reject) => {
      timerId = setTimeoutFn(() => {
        expired = true;
        reject(new Error(`Timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      load().then(resolve, reject);
    }).catch((error) => {
      if (pending.get(key) === promise) {
        retries.set(key, retry + 1);
        pending.delete(key);
      }
      throw new RuntimeDependencyError(label, error);
    }).finally(() => {
      clearTimeoutFn(timerId);
      if (moduleUrl) revokeObjectURLFn(moduleUrl);
    });
    pending.set(key, promise);
    return promise;
  };
}
