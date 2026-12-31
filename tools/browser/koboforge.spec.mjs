import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { RUNTIME_DEPENDENCIES } from "../../js/runtime-dependencies.js";

const PDFJS_MODULE_URL = RUNTIME_DEPENDENCIES.pdfjs.url;
const PDFJS_WORKER_URL = RUNTIME_DEPENDENCIES.pdfjs.workerUrl;

const jsZipBrowserPath = fileURLToPath(
  new URL("../../node_modules/jszip/dist/jszip.min.js", import.meta.url),
);
const mammothBrowserPath = fileURLToPath(
  new URL("../../node_modules/mammoth/mammoth.browser.min.js", import.meta.url),
);
const pdfJsBrowserPath = fileURLToPath(
  new URL("../../node_modules/pdfjs-dist/build/pdf.min.mjs", import.meta.url),
);
const pdfJsWorkerPath = fileURLToPath(
  new URL("../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url),
);
const docxFixturePath = fileURLToPath(
  new URL("../fixtures/numbers-13-15-outline-slim.docx", import.meta.url),
);
const realDocumentsDir = fileURLToPath(
  new URL("../fixtures/real-documents/", import.meta.url),
);
const realDocumentExpectations = JSON.parse(await readFile(
  join(realDocumentsDir, "expectations.json"),
  "utf8",
));
const supportedRealDocumentFormats = Object.freeze({
  ".docx": { formatLabel: "DOCX", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  ".pdf": { formatLabel: "PDF", mimeType: "application/pdf" },
  ".txt": { formatLabel: "TXT", mimeType: "text/plain" },
  ".md": { formatLabel: "Markdown", mimeType: "text/markdown" },
  ".markdown": { formatLabel: "Markdown", mimeType: "text/markdown" },
  ".png": { formatLabel: "Image", mimeType: "image/png", image: true },
  ".jpg": { formatLabel: "Image", mimeType: "image/jpeg", image: true },
  ".jpeg": { formatLabel: "Image", mimeType: "image/jpeg", image: true },
  ".gif": { formatLabel: "Image", mimeType: "image/gif", image: true },
  ".webp": { formatLabel: "Image", mimeType: "image/webp", image: true },
});
const realDocumentControlFiles = new Set(["README.md", "expectations.json"]);
const realDocumentNames = (await readdir(realDocumentsDir, { withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name)
  .filter((name) => !name.startsWith(".") && !realDocumentControlFiles.has(name))
  .sort((left, right) => left.localeCompare(right));
const unsupportedRealDocumentNames = realDocumentNames.filter((name) => (
  !supportedRealDocumentFormats[extname(name).toLowerCase()]
));
const staleRealDocumentExpectations = Object.keys(realDocumentExpectations).filter((name) => (
  !realDocumentNames.includes(name)
));
const realDocumentFixtures = realDocumentNames
  .filter((name) => supportedRealDocumentFormats[extname(name).toLowerCase()])
  .map((name) => ({
    name,
    path: join(realDocumentsDir, name),
    ...supportedRealDocumentFormats[extname(name).toLowerCase()],
    ...(realDocumentExpectations[name] || {}),
  }));
const runtimeErrors = new WeakMap();

async function studyFormattingDocxBuffer() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );
  zip.folder("_rels").file(
    ".rels",
    `<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  const word = zip.folder("word");
  word.file(
    "document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Study worksheet</w:t></w:r></w:p>
  <w:p><w:r><w:rPr><w:u w:val="thick"/></w:rPr><w:t>Underlined study prompt</w:t></w:r></w:p>
  <w:p/><w:p/><w:p><w:pPr><w:spacing w:before="120"/></w:pPr></w:p>
  <w:p><w:r><w:t>Next study prompt</w:t></w:r></w:p>
  <w:sectPr/>
</w:body></w:document>`,
  );
  word.file(
    "styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
</w:styles>`,
  );
  word.folder("_rels").file(
    "document.xml.rels",
    `<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

function pdfTextItem(str, x, y, width, {
  height = 11,
  fontName = "Helvetica",
  hasEOL = false,
} = {}) {
  return {
    str,
    transform: [1, 0, 0, height, x, y],
    width,
    height,
    fontName,
    hasEOL,
  };
}

function pdfFidelityModuleSource() {
  const items = [
    pdfTextItem("1", 72, 748, 3.7, { height: 6.6, fontName: "Helvetica-Bold" }),
    pdfTextItem("And every source word remains in order.", 75.7, 744, 250, { hasEOL: true }),
    pdfTextItem("The L", 72, 720, 28),
    pdfTextItem("ORD", 100, 720, 17, { height: 7.7 }),
    pdfTextItem(" ", 117, 720, 4, { height: 0 }),
    pdfTextItem("continues without losing a word.", 121, 720, 190, { hasEOL: true }),
  ];
  for (let index = 0; index < 8; index += 1) {
    const y = 690 - (index * 48);
    items.push(pdfTextItem(
      `Full width sentence ${index + 1} crosses the apparent gutter safely.`,
      72,
      y,
      315,
      { hasEOL: true },
    ));
    items.push(pdfTextItem(
      `Indented continuation ${index + 1} stays immediately after it.`,
      190,
      y - 24,
      230,
      { hasEOL: true },
    ));
  }
  const outlineItems = [
    pdfTextItem("Study outline", 72, 760, 70, { hasEOL: true }),
    pdfTextItem("1)", 90, 730, 10),
    pdfTextItem(" ", 100, 730, 8, { height: 0 }),
    pdfTextItem("The Problem", 108, 730, 68, { hasEOL: true }),
    pdfTextItem("a)", 126, 700, 10),
    pdfTextItem(" ", 136, 700, 8, { height: 0 }),
    pdfTextItem("Death: first study point", 144, 700, 130, { hasEOL: true }),
    pdfTextItem("b)", 126, 640, 10),
    pdfTextItem(" ", 136, 640, 8, { height: 0 }),
    pdfTextItem("Denial: second study point", 144, 640, 145, { hasEOL: true }),
    pdfTextItem("2)", 90, 580, 10),
    pdfTextItem(" ", 100, 580, 8, { height: 0 }),
    pdfTextItem("The Solution", 108, 580, 68, { hasEOL: true }),
  ];
  const pages = [{
    width: 596,
    height: 842,
    items,
  }, {
    width: 596,
    height: 842,
    items: outlineItems,
  }];
  return `
export const GlobalWorkerOptions = {};
export const OPS = {};
const pages = ${JSON.stringify(pages)};
export function getDocument() {
  return {
    promise: Promise.resolve({
      numPages: pages.length,
      async getPage(number) {
        const source = pages[number - 1];
        return {
          commonObjs: { get() { throw new Error("font metadata unavailable"); } },
          getViewport() { return { width: source.width, height: source.height }; },
          async getTextContent() { return { items: source.items, styles: {} }; },
          async getOperatorList() { return { fnArray: [], argsArray: [] }; },
        };
      },
      async destroy() {},
    }),
  };
}`;
}

function pdfReadabilityModuleSource() {
  const pages = [{
    width: 596,
    height: 842,
    items: [
      pdfTextItem("Grace taught my heart to fear", 72, 760, 168, { hasEOL: true }),
      pdfTextItem("And grace my fears relieved", 72, 742, 158, { hasEOL: true }),
      pdfTextItem("How precious did that grace appear", 72, 724, 205, { hasEOL: true }),
      pdfTextItem("The hour I first believed", 72, 706, 150, { hasEOL: true }),
    ],
  }, {
    width: 596,
    height: 842,
    items: [
      pdfTextItem(
        "After the plague, the LORD said to Moses  and to Eleazar",
        72,
        740,
        265,
        { hasEOL: true },
      ),
      pdfTextItem("2", 260, 747, 4, { height: 6, fontName: "Helvetica-Bold" }),
      pdfTextItem("the son of Aaron, the priest.", 72, 722, 170, { hasEOL: true }),
    ],
  }];
  return `
export const GlobalWorkerOptions = {};
export const OPS = {};
const pages = ${JSON.stringify(pages)};
export function getDocument() {
  return {
    promise: Promise.resolve({
      numPages: pages.length,
      async getPage(number) {
        const source = pages[number - 1];
        return {
          commonObjs: { get() { throw new Error("font metadata unavailable"); } },
          getViewport() { return { width: source.width, height: source.height }; },
          async getTextContent() { return { items: source.items, styles: {} }; },
          async getOperatorList() { return { fnArray: [], argsArray: [] }; },
        };
      },
      async destroy() {},
    }),
  };
}`;
}

test.beforeEach(async ({ page }) => {
  const errors = [];
  runtimeErrors.set(page, errors);
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });

  await page.addInitScript({ path: jsZipBrowserPath });
  await page.addInitScript({ path: mammothBrowserPath });
  await page.route(/^https:\/\//, async (route) => {
    const resourceType = route.request().resourceType();
    const contentType = resourceType === "stylesheet"
      ? "text/css"
      : "application/javascript";
    await route.fulfill({ status: 200, contentType, body: "" });
  });
});

test.afterEach(async ({ page }) => {
  await page.waitForTimeout(100);
  expect(runtimeErrors.get(page), "unexpected browser runtime errors").toEqual([]);
});

async function openBookDetails(page) {
  const details = page.locator("details.book-details");
  if (await details.count()) {
    await details.evaluate((el) => {
      el.open = true;
    });
  }
}

async function routeLocalPdfJs(page) {
  const [moduleBody, workerBody] = await Promise.all([
    readFile(pdfJsBrowserPath),
    readFile(pdfJsWorkerPath),
  ]);
  const response = (body) => ({
    status: 200,
    contentType: "application/javascript",
    headers: { "access-control-allow-origin": "*" },
    body,
  });
  await page.route(
    (url) => url.origin + url.pathname === PDFJS_MODULE_URL,
    (route) => route.fulfill(response(moduleBody)),
  );
  await page.route(
    (url) => url.origin + url.pathname === PDFJS_WORKER_URL,
    (route) => route.fulfill(response(workerBody)),
  );
}

async function routeStubPdfJs(page, body) {
  await routeLocalPdfJs(page);
  const integrity = "sha384-" + createHash("sha384").update(body).digest("base64");
  await page.route("**/js/runtime-dependencies.js*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source.replace(RUNTIME_DEPENDENCIES.pdfjs.integrity, integrity) });
  });
  await page.route(PDFJS_MODULE_URL, (route) => route.fulfill({
    contentType: "application/javascript",
    headers: { "access-control-allow-origin": "*" },
    body,
  }));
}

function normalizeDocumentText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

async function downloadPublication(page, trigger = () => page.locator("#downloadBtn").click()) {
  const downloadPromise = page.waitForEvent("download");
  await trigger();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const archive = await JSZip.loadAsync(await readFile(downloadPath));
  const imageName = Object.keys(archive.files).find((name) => /^OEBPS\/images\//.test(name));
  return {
    suggestedFilename: download.suggestedFilename(),
    chapterCount: archive.file(/^OEBPS\/chapter-\d+\.xhtml$/).length,
    chapter: await archive.file("OEBPS/chapter-1.xhtml").async("string"),
    opf: await archive.file("OEBPS/content.opf").async("string"),
    imageName: imageName || "",
    imageBytes: imageName ? await archive.file(imageName).async("uint8array") : null,
  };
}

function stablePackageDocument(opf) {
  return opf
    .replace(/<dc:identifier id="bookid">[^<]+<\/dc:identifier>/, '<dc:identifier id="bookid">generated</dc:identifier>')
    .replace(/<meta property="dcterms:modified">[^<]+<\/meta>/, '<meta property="dcterms:modified">generated</meta>');
}

test("real-document corpus contains supported conversion inputs", () => {
  expect(realDocumentFixtures.length, "add at least one real conversion document").toBeGreaterThan(0);
  expect(
    unsupportedRealDocumentNames,
    "move unsupported files out of the corpus or add an intentional KoboForge format mapping",
  ).toEqual([]);
  expect(
    staleRealDocumentExpectations,
    "each expectations.json key should name a discovered corpus file",
  ).toEqual([]);
  for (const [name, expectation] of Object.entries(realDocumentExpectations)) {
    const isObject = !!expectation && typeof expectation === "object" && !Array.isArray(expectation);
    expect(isObject, `${name} expectations should be an object`).toBe(true);
    if (!isObject) continue;
    if (expectation.minWords !== undefined) {
      expect(
        Number.isInteger(expectation.minWords) && expectation.minWords > 0,
        `${name} minWords should be a positive integer`,
      ).toBe(true);
    }
    if (expectation.sourcePages !== undefined) {
      expect(
        Number.isInteger(expectation.sourcePages) && expectation.sourcePages > 0,
        `${name} sourcePages should be a positive integer`,
      ).toBe(true);
    }
    if (expectation.contains !== undefined) {
      expect(
        Array.isArray(expectation.contains)
          && expectation.contains.every((phrase) => typeof phrase === "string" && phrase.length > 0),
        `${name} contains should be an array of non-empty strings`,
      ).toBe(true);
    }
  }
});

for (const fixture of realDocumentFixtures) {
  test(`converts real document and exports EPUB: ${fixture.name}`, async ({ page }, testInfo) => {
    testInfo.setTimeout(60_000);
    if (fixture.formatLabel === "PDF") await routeLocalPdfJs(page);

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#deviceSpec")).not.toHaveText("—");
    await page.locator("#fileInput").setInputFiles({
      name: fixture.name,
      mimeType: fixture.mimeType,
      buffer: await readFile(fixture.path),
    });

    const preview = page.locator("#deviceBookContent");
    await expect(page.locator("#status")).toHaveText(
      `${fixture.formatLabel} ready · editable · Kobo Libra Colour`,
      { timeout: 30_000 },
    );
    await expect(page.locator("#downloadBtn")).toBeEnabled();
    await expect(preview).toHaveAttribute("contenteditable", "true");

    if (fixture.image) {
      await expect(preview.locator("img")).toHaveCount(1);
    } else {
      const minimumWords = fixture.minWords || 1;
      const displayedWords = Number(
        ((await page.locator("#statWords").textContent()) || "0").replace(/\D/g, ""),
      );
      expect(displayedWords, "preview word count should not collapse").toBeGreaterThanOrEqual(minimumWords);
      const previewText = normalizeDocumentText(await preview.textContent());
      for (const phrase of fixture.contains || []) {
        expect(previewText, `preview should retain: ${phrase}`).toContain(phrase);
      }
    }
    if (fixture.sourcePages) {
      const sourcePages = preview.locator(".kf-pdf-page");
      await expect(sourcePages).toHaveCount(fixture.sourcePages);
      expect(await sourcePages.evaluateAll((pages) => (
        pages.map((page) => page.getAttribute("data-source-page"))
      ))).toEqual(
        Array.from({ length: fixture.sourcePages }, (_, index) => String(index + 1)),
      );
    }

    const downloadPromise = page.waitForEvent("download");
    await page.locator("#downloadBtn").click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();

    const archive = await JSZip.loadAsync(await readFile(downloadPath));
    expect(await archive.file("mimetype").async("string")).toBe("application/epub+zip");
    const chapterNames = Object.keys(archive.files)
      .filter((name) => /^OEBPS\/chapter-\d+\.xhtml$/.test(name))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    expect(chapterNames.length, "export should contain at least one EPUB chapter").toBeGreaterThan(0);
    const chapterHtml = await Promise.all(
      chapterNames.map((name) => archive.file(name).async("string")),
    );
    const joinedChapterHtml = chapterHtml.join("\n");
    expect(joinedChapterHtml).not.toContain("data:image/");
    expect(joinedChapterHtml).not.toMatch(/<(?:script|iframe|object|embed|form)\b/i);

    if (fixture.image) {
      expect(joinedChapterHtml).toMatch(/<img\b/i);
      const imageReferences = await page.evaluate((chapters) => (
        chapters.flatMap((html) => {
          const doc = new DOMParser().parseFromString(html, "application/xhtml+xml");
          return Array.from(doc.querySelectorAll("img[src]"), (image) => image.getAttribute("src"));
        })
      ), chapterHtml);
      expect(imageReferences.length, "image fixture should retain an EPUB image reference").toBeGreaterThan(0);
      for (const reference of imageReferences) {
        const archivePath = posix.normalize(posix.join("OEBPS", reference));
        expect(archive.file(archivePath), `EPUB image should resolve: ${reference}`).not.toBeNull();
      }
    } else {
      const epubText = await page.evaluate((chapters) => (
        chapters.map((html) => {
          const doc = new DOMParser().parseFromString(html, "application/xhtml+xml");
          return doc.documentElement?.textContent || "";
        }).join(" ").replace(/\s+/g, " ").trim()
      ), chapterHtml);
      const epubWords = epubText ? epubText.split(/\s+/).length : 0;
      expect(epubWords, "downloaded EPUB word count should not collapse").toBeGreaterThanOrEqual(
        fixture.minWords || 1,
      );
      for (const phrase of fixture.contains || []) {
        expect(epubText, `downloaded EPUB should retain: ${phrase}`).toContain(phrase);
      }
      if (fixture.sourcePages) {
        const epubSourcePages = await page.evaluate((chapters) => (
          chapters.flatMap((html) => {
            const doc = new DOMParser().parseFromString(html, "application/xhtml+xml");
            return Array.from(
              doc.querySelectorAll(".kf-pdf-page[data-source-page]"),
              (element) => element.getAttribute("data-source-page"),
            );
          })
        ), chapterHtml);
        expect(epubSourcePages).toEqual(
          Array.from({ length: fixture.sourcePages }, (_, index) => String(index + 1)),
        );
      }
    }
  });
}

test("replaces an automatic book title when a new document is imported", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");

  await page.locator("#fileInput").setInputFiles({
    name: "first-sermon.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("The first sermon body."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );
  await expect(page.locator("#bookTitle")).toHaveValue("first-sermon");

  await page.locator("#fileInput").setInputFiles({
    name: "second-sermon.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("The replacement sermon body."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );
  await expect(page.locator("#deviceBookContent")).toContainText("The replacement sermon body.");
  await expect(page.locator("#bookTitle")).toHaveValue("second-sermon");

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("second-sermon.epub");
  const archive = await JSZip.loadAsync(await readFile(await download.path()));
  const packageDocument = await archive.file("OEBPS/content.opf").async("string");
  expect(packageDocument).toContain("<dc:title>second-sermon</dc:title>");
  expect(packageDocument).not.toContain("<dc:title>first-sermon</dc:title>");

  await openBookDetails(page);
  await page.locator("#bookTitle").fill("Combined sermon notes");
  await page.locator("#fileInput").setInputFiles({
    name: "third-sermon.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("A third source under a deliberate book title."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );
  await expect(page.locator("#bookTitle")).toHaveValue("Combined sermon notes");

  await page.locator("#bookTitle").fill("third-sermon");
  await page.locator("#fileInput").setInputFiles({
    name: "fourth-sermon.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("A fourth source under a title matching the previous automatic title."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );
  await expect(page.locator("#bookTitle")).toHaveValue("third-sermon");
});

test("protects unsaved body edits from Clear and tab close", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "protected-edit.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Original protected text."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );

  const preview = page.locator("#deviceBookContent");
  expect(await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);

  await preview.evaluate((element) => {
    const paragraph = element.querySelector("p");
    if (!paragraph) throw new Error("TXT preview did not contain an editable paragraph");
    paragraph.textContent = "Unsaved protected edit.";
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: "Unsaved protected edit.",
    }));
  });
  await expect(preview).toContainText("Unsaved protected edit.");
  expect(await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(true);

  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("discard the loaded file and your body edits");
    await dialog.dismiss();
  });
  await page.locator("#clearBtn").click();
  await expect(preview).toContainText("Unsaved protected edit.");
  await expect(page.locator("#downloadBtn")).toBeEnabled();

  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#clearBtn").click();
  await expect(page.locator("#status")).toHaveText("Waiting for a document.");
  await expect(page.locator("#downloadBtn")).toBeDisabled();
  expect(await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);
});

test("restores an edited image book and exports the same publication after reload", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await openBookDetails(page);
  await page.locator("#preserveTables").uncheck();
  await page.locator("#fileInput").setInputFiles({
    name: "recovery-art.png",
    mimeType: "image/png",
    buffer: PNG_1x1,
  });
  await expect(page.locator("#status")).toHaveText(
    "Image ready · editable · Kobo Libra Colour",
  );
  await page.locator("#bookTitle").fill("Recovered artwork");
  await page.locator("#bookAuthor").fill("KoboForge recovery test");
  await page.locator("#bookLang").fill("fr");
  await page.locator("#splitChapters").check();
  await page.locator("#deviceSelect").selectOption("sage");
  await expect(page.locator("#status")).toHaveText("Image ready · editable · Kobo Sage");

  const image = page.locator("#deviceBookContent img");
  await image.click();
  await page.locator("#imageSizeRange").evaluate((element) => {
    element.value = "75";
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(image).toHaveAttribute("data-kf-width", "75");
  await expect(page.locator("#draftRecoveryStatus")).toContainText("Recovery draft saved locally");
  expect(await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);

  const beforeReload = await downloadPublication(page);
  expect(beforeReload.suggestedFilename).toBe("recovered-artwork.epub");
  expect(beforeReload.chapter).not.toMatch(/(?:data:image|blob:)/);
  expect(beforeReload.imageName).toMatch(/^OEBPS\/images\/image-1\.(?:png|jpe?g)$/);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#restoreDraftBtn")).toBeVisible();
  await expect(page.locator("#downloadBtn")).toBeDisabled();
  await page.locator("#restoreDraftBtn").click();

  await expect(page.locator("#status")).toContainText("restored from local recovery");
  await expect(page.locator("#bookTitle")).toHaveValue("Recovered artwork");
  await expect(page.locator("#bookAuthor")).toHaveValue("KoboForge recovery test");
  await expect(page.locator("#bookLang")).toHaveValue("fr");
  await expect(page.locator("#preserveTables")).not.toBeChecked();
  await expect(page.locator("#splitChapters")).toBeChecked();
  await expect(page.locator("#deviceSelect")).toHaveValue("sage");
  const restoredImage = page.locator("#deviceBookContent img");
  await expect(restoredImage).toHaveAttribute("data-kf-width", "75");
  await expect(restoredImage).toHaveAttribute("src", /^data:image\//);
  expect(await restoredImage.getAttribute("src")).not.toContain("blob:");

  const afterReload = await downloadPublication(page);
  expect(afterReload.suggestedFilename).toBe(beforeReload.suggestedFilename);
  expect(afterReload.chapter).toBe(beforeReload.chapter);
  expect(stablePackageDocument(afterReload.opf)).toBe(stablePackageDocument(beforeReload.opf));
  expect(afterReload.imageName).toBe(beforeReload.imageName);
  expect(Buffer.from(afterReload.imageBytes)).toEqual(Buffer.from(beforeReload.imageBytes));
});

async function openExportBook(page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "chapters.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# First section\n\nFirst paragraph.\n\n# Second section\n\nSecond paragraph."),
  });
  await expect(page.locator("#downloadBtn")).toBeEnabled();
}

test("Download produces one EPUB when animation frames are paused", async ({ page }) => {
  await page.addInitScript(() => {
    let frameId = 0;
    window.requestAnimationFrame = () => ++frameId;
    window.cancelAnimationFrame = () => {};
  });
  await openExportBook(page);

  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 5000 }),
    page.locator("#downloadBtn").evaluate((button) => button.click()),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.epub$/i);
  const archive = await JSZip.loadAsync(await readFile(await download.path()));
  expect(await archive.file("OEBPS/chapter-1.xhtml").async("string")).toContain("First paragraph.");
  await page.waitForTimeout(1000);
  expect(downloads).toHaveLength(1);
});

test("two rapid Download clicks produce one EPUB", async ({ page }) => {
  await openExportBook(page);
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  await downloadPublication(page, () => page.locator("#downloadBtn").evaluate((button) => {
    button.click();
    button.click();
  }));
  // Give a concurrent export of the same small book time to finish too.
  await page.waitForTimeout(1000);
  expect(downloads).toHaveLength(1);
});

test("Download uses the chapter split setting at click time", async ({ page }) => {
  await openExportBook(page);
  await page.evaluate(() => { document.querySelector("#splitChapters").checked = true; });
  const publication = await downloadPublication(page, () => page.evaluate(() => {
    document.querySelector("#downloadBtn").click();
    document.querySelector("#splitChapters").click();
  }));
  await expect(page.locator("#splitChapters")).not.toBeChecked();
  expect(publication.chapterCount).toBe(2);
});

test("Download exports again after success", async ({ page }) => {
  await openExportBook(page);
  await downloadPublication(page);
  expect((await downloadPublication(page)).chapter).toContain("First paragraph.");
});

test("Download retries after ZIP generation fails", async ({ page }) => {
  await openExportBook(page);
  await page.evaluate(() => {
    const original = window.JSZip.prototype.generateAsync;
    window.JSZip.prototype.generateAsync = function () {
      window.JSZip.prototype.generateAsync = original;
      throw new Error("Forced ZIP failure");
    };
  });
  await page.locator("#downloadBtn").click();
  await expect(page.locator("#status")).toHaveText("Forced ZIP failure");
  const errors = runtimeErrors.get(page);
  expect(errors).toHaveLength(1);
  expect(errors.shift()).toContain("Forced ZIP failure");
  expect((await downloadPublication(page)).chapter).toContain("First paragraph.");
});

test("successful Download asks to keep or clear the recovery draft", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "export-draft.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Keep or clear this recovery draft after export."),
  });
  await expect(page.locator("#draftRecoveryStatus")).toContainText("Recovery draft saved locally");
  await downloadPublication(page);
  await expect(page.locator("#draftRecoveryStatus")).toContainText("Keep the private recovery draft");
  await expect(page.locator("#keepDraftBtn")).toBeVisible();
  await expect(page.locator("#keepDraftBtn")).toHaveText("Keep recovery draft");
  await expect(page.locator("#clearDraftBtn")).toBeVisible();
  await expect(page.locator("#clearDraftBtn")).toHaveText("Clear draft");
  await expect(page.locator("#restoreDraftBtn")).toBeHidden();
  await expect(page.locator("#discardDraftBtn")).toBeHidden();
  await expect(page.locator("#downloadBtn")).toBeEnabled();

  await page.locator("#keepDraftBtn").click();
  await expect(page.locator("#draftRecoveryStatus")).toContainText("Recovery draft kept");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#restoreDraftBtn")).toBeVisible();
  await page.locator("#restoreDraftBtn").click();
  await expect(page.locator("#status")).toContainText("restored from local recovery");
  await expect(page.locator("#downloadBtn")).toBeEnabled();

  await downloadPublication(page);
  await expect(page.locator("#clearDraftBtn")).toBeVisible();
  await page.locator("#clearDraftBtn").click();
  await expect(page.locator("#draftRecoveryStatus")).toContainText("draft cleared");
  await expect(page.locator("#downloadBtn")).toBeEnabled();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-koboforge-ready", "true");
  await expect(page.locator("#restoreDraftBtn")).toBeHidden();
  await expect(page.locator("#status")).toHaveText("Waiting for a document.");
});

test("discard and Clear remove the IndexedDB recovery draft", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "discard-me.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Discard this local recovery copy."),
  });
  await expect(page.locator("#draftRecoveryStatus")).toContainText("Recovery draft saved locally");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#discardDraftBtn")).toBeVisible();
  await page.locator("#discardDraftBtn").click();
  await expect(page.locator("#draftRecoveryStatus")).toContainText("draft discarded");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-koboforge-ready", "true");
  await expect(page.locator("#restoreDraftBtn")).toBeHidden();

  await page.locator("#fileInput").setInputFiles({
    name: "clear-me.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Clear this local recovery copy."),
  });
  await expect(page.locator("#draftRecoveryStatus")).toContainText("Recovery draft saved locally");
  await page.locator("#clearBtn").click();
  await expect(page.locator("#draftRecoveryStatus")).toContainText("draft cleared");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#restoreDraftBtn")).toBeHidden();
  await expect(page.locator("#status")).toHaveText("Waiting for a document.");
});

function readStoredDrafts(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("koboforge-drafts", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const drafts = database.transaction("drafts").objectStore("drafts").getAll();
      database.close();
      drafts.onerror = () => reject(drafts.error);
      drafts.onsuccess = () => resolve(drafts.result);
    };
  }));
}

async function importStoredDraft(page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "private.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Private text from the earlier draft."),
  });
  const status = page.locator("#draftRecoveryStatus");
  await expect(status).toContainText("Recovery draft saved locally");
  const saved = await readStoredDrafts(page);
  expect(saved).toHaveLength(1);
  return saved;
}

async function editPendingTitle(page) {
  const now = new Date();
  await page.clock.install({ time: now });
  await importStoredDraft(page);
  await openBookDetails(page);
  await page.clock.pauseAt(new Date(now.getTime() + 60_000));
  await page.locator("#bookTitle").fill("Updated title");
}

function hideDocument(page) {
  return page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function hidePage(page) {
  return page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
}

for (const [event, dispatch] of [["visibilitychange", hideDocument], ["pagehide", hidePage]]) {
  test(`${event} saves a pending title before the debounce expires`, async ({ page }) => {
    await editPendingTitle(page);
    await dispatch(page);
    await expect.poll(async () => (await readStoredDrafts(page))[0]?.book.title).toBe("Updated title");
    await page.clock.resume();
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#restoreDraftBtn").click();
    await expect(page.locator("#bookTitle")).toHaveValue("Updated title");
  });
}

test("Clear cancels a pending title before visibilitychange and pagehide", async ({ page }) => {
  await editPendingTitle(page);
  await page.locator("#clearBtn").evaluate(button => button.click());
  await hideDocument(page);
  await hidePage(page);
  await page.clock.runFor(700);
  await expect(page.locator("#draftRecoveryStatus")).toContainText("draft cleared");
  expect(await readStoredDrafts(page)).toEqual([]);
  await page.clock.resume();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-koboforge-ready", "true");
  expect(await readStoredDrafts(page)).toEqual([]);
  await expect(page.locator("#restoreDraftBtn")).toBeHidden();
});

async function failAutosaveWithStoredDraft(page) {
  const saved = await importStoredDraft(page);
  const status = page.locator("#draftRecoveryStatus");
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new DOMException("Storage full", "QuotaExceededError");
    };
  });
  await openBookDetails(page);
  await page.locator("#bookTitle").fill("Unsaved title");
  await expect(status).toHaveText(
    "This browser could not save a recovery draft. Keep this tab open; editing and Download still work.",
  );
  expect(await readStoredDrafts(page)).toEqual(saved);
  return saved;
}

test("Clear deletes the earlier draft after an autosave failure", async ({ page }) => {
  await failAutosaveWithStoredDraft(page);
  await page.locator("#clearBtn").click();
  await expect.poll(() => readStoredDrafts(page)).toEqual([]);
  await expect(page.locator("#draftRecoveryStatus")).toContainText("draft cleared");

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-koboforge-ready", "true");
  expect(await readStoredDrafts(page)).toEqual([]);
  await expect(page.locator("#restoreDraftBtn")).toBeHidden();
  await expect(page.locator("#status")).toHaveText("Waiting for a document.");
});

test("Clear warns when deletion also fails after an autosave failure", async ({ page }) => {
  const saved = await failAutosaveWithStoredDraft(page);
  await page.evaluate(() => {
    IDBObjectStore.prototype.delete = function () {
      throw new DOMException("Deletion blocked", "UnknownError");
    };
  });
  await page.locator("#clearBtn").click();
  await expect(page.locator("#draftRecoveryStatus")).toHaveText(
    "This browser could not discard the recovery draft. Clear site data before using a shared device.",
  );
  expect(await readStoredDrafts(page)).toEqual(saved);
});

test("removes an unknown draft schema with an actionable status", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("koboforge-drafts", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("drafts", "readwrite");
      transaction.objectStore("drafts").put({ schemaVersion: 999 }, "active-book");
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
  }));

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#draftRecoveryStatus")).toContainText(
    "unreadable or outdated local draft was removed",
  );
  await expect(page.locator("#restoreDraftBtn")).toBeHidden();
  expect(await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("koboforge-drafts", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("drafts", "readonly");
      const get = transaction.objectStore("drafts").get("active-book");
      get.onsuccess = () => {
        database.close();
        resolve(get.result === undefined);
      };
      get.onerror = () => reject(get.error);
    };
  }))).toBe(true);
});

test("keeps editing and export available when IndexedDB fails", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", {
      configurable: true,
      value: {
        open() {
          throw new DOMException("Storage blocked for test", "QuotaExceededError");
        },
      },
    });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#draftRecoveryStatus")).toContainText(
    "Local recovery is unavailable",
  );
  await page.locator("#fileInput").setInputFiles({
    name: "storage-failure.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Original text while storage is blocked."),
  });
  const preview = page.locator("#deviceBookContent");
  await preview.evaluate((element) => {
    const paragraph = element.querySelector("p");
    paragraph.textContent = "Edited and exported without storage.";
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
  await expect(page.locator("#downloadBtn")).toBeEnabled();
  const publication = await downloadPublication(page);
  expect(publication.chapter).toContain("Edited and exported without storage.");
  expect(publication.chapter).not.toContain("Original text while storage is blocked.");
});

test("imports TXT, exports a direct Kobo edit, and packages metadata", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");

  await page.locator("#fileInput").setInputFiles({
    name: "browser-smoke.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Original browser smoke text."),
  });

  const preview = page.locator("#deviceBookContent");
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );
  await expect(page.locator("#downloadBtn")).toBeEnabled();
  await expect(preview).toHaveAttribute("contenteditable", "true");
  await expect(preview).toContainText("Original browser smoke text.");

  await openBookDetails(page);
  await page.locator("#bookTitle").fill("Browser Smoke Title");
  await page.locator("#bookAuthor").fill("KoboForge Test");
  await preview.evaluate((element) => {
    const paragraph = element.querySelector("p");
    if (!paragraph) throw new Error("TXT preview did not contain an editable paragraph");
    paragraph.textContent = "Edited inside the paginated Kobo preview.";
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: "Edited inside the paginated Kobo preview.",
    }));
  });
  await expect(page.locator("#editedBadge")).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("browser-smoke-title.epub");
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();

  const archive = await JSZip.loadAsync(await readFile(downloadPath));
  const mimetype = await archive.file("mimetype").async("string");
  const chapter = await archive.file("OEBPS/chapter-1.xhtml").async("string");
  const packageDocument = await archive.file("OEBPS/content.opf").async("string");

  expect(mimetype).toBe("application/epub+zip");
  expect(chapter).toContain("Edited inside the paginated Kobo preview.");
  expect(chapter).not.toContain("kf-edit-jump");
  expect(chapter).not.toContain("kf-tc-block");
  expect(chapter).not.toContain("Original browser smoke text.");
  expect(packageDocument).toContain("<dc:title>Browser Smoke Title</dc:title>");
  expect(packageDocument).toContain("<dc:creator>KoboForge Test</dc:creator>");
  await expect(page.locator("#status")).toContainText(
    "EPUB downloaded with your edits",
  );
});

const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("processes an imported image for the selected Kobo", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "phone-photo.png",
    mimeType: "image/png",
    buffer: PNG_1x1,
  });

  const image = page.locator("#deviceBookContent img");
  await expect(image).toHaveCount(1);
  await expect(page.locator("#status")).toContainText(/image/i);
  await expect(page.locator("#status")).not.toContainText("Unsupported file type");
  await expect(image).toHaveAttribute("data-kf-image-id", /kf-image-/);
  await expect(image).toHaveAttribute("src", /^data:image\//);
});

test("holds the image-size slider steady in a phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "phone-slider.png",
    mimeType: "image/png",
    buffer: PNG_1x1,
  });

  const image = page.locator("#deviceBookContent img");
  await expect(image).toHaveCount(1);
  await image.click();
  const control = page.locator("#imageSizeControl");
  const range = page.locator("#imageSizeRange");
  await expect(control).toBeVisible();
  await control.evaluate((element) => element.scrollIntoView({ block: "nearest", inline: "center" }));

  const initialScroll = await page.evaluate(() => {
    const lane = document.querySelector("#imageSizeControl")?.closest(".tb-lane");
    const screen = document.querySelector("#deviceScreen");
    if (screen) screen.scrollTop = Math.min(20, screen.scrollHeight - screen.clientHeight);
    return {
      pageY: window.scrollY,
      laneX: lane?.scrollLeft || 0,
      screenY: screen?.scrollTop || 0,
    };
  });
  const box = await range.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.locator("html")).toHaveClass(/kf-slider-held/);
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 4 });

  const resizedWidth = Number(await range.inputValue());
  expect(resizedWidth).toBeGreaterThanOrEqual(25);
  expect(resizedWidth).toBeLessThan(85);
  await expect(image).toHaveAttribute("data-kf-width", String(resizedWidth));
  expect(await page.evaluate(() => {
    const lane = document.querySelector("#imageSizeControl")?.closest(".tb-lane");
    const screen = document.querySelector("#deviceScreen");
    return {
      pageY: window.scrollY,
      laneX: lane?.scrollLeft || 0,
      screenY: screen?.scrollTop || 0,
    };
  })).toEqual(initialScroll);

  await page.mouse.up();
  await expect(page.locator("html")).not.toHaveClass(/kf-slider-held/);
  await expect(page.locator("#status")).toContainText("Image width set to");
});

for (const fillerCount of [0, 20]) {
test(`Find follows the containing heading rather than a stale editing caret (${fillerCount ? "multiple pages" : "same page"})`, async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "outline-find.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# First section\n\nNeedle one.\n\n" +
      "A quiet paragraph between the sections with enough words to fill the reader.\n\n".repeat(fillerCount) +
      "# Second section\n\nNeedle two.\n\n# Third section\n\nNo match here."),
  });
  const selected = page.locator('#bookOutline [aria-current="location"]');
  await expect(page.locator("#bookOutline button")).toHaveCount(3);
  await page.locator("#bookOutline button").last().click();
  await expect(selected).toHaveText("Third section");
  await page.locator("#findInBook").fill("needle");
  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  await expect(selected).toHaveText("First section");
  const firstPage = await page.locator("#devicePageStatus").textContent();
  await page.locator("#findInBookNext").click();
  await expect(selected).toHaveText("Second section");
  if (fillerCount) await expect(page.locator("#devicePageStatus")).not.toHaveText(firstPage);
  await page.locator("#findInBookPrev").click();
  await expect(selected).toHaveText("First section");
  await expect(page.locator("#devicePageStatus")).toHaveText(firstPage);
  await page.locator("#bookOutline button").last().click();
  await expect(selected).toHaveText("Third section");
});
}

test("keeps Find-in-book current state accessible, fresh, and out of exports", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "find-query.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Alpha first.\n\nBeta only.\n\nAlpha last."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );
  await expect(page.locator("#findInBook")).toHaveAttribute(
    "aria-describedby",
    "findInBookStatus",
  );
  await page.locator("#deviceBookContent p").first().evaluate((paragraph) => {
    paragraph.setAttribute("aria-current", "page");
  });

  await page.locator("#findInBook").fill("alpha");
  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  await expect(page.locator(".kf-find-hit")).toContainText("Alpha first");
  await expect(page.locator(".kf-find-hit")).toHaveAttribute("aria-current", "location");
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { consumed: true }]) {
    const prevented = await page.locator("#findInBook").evaluate((input, options) => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options });
      if (options.consumed) event.preventDefault();
      input.dispatchEvent(event);
      return event.defaultPrevented;
    }, options);
    expect(prevented).toBe(!!options.consumed);
    await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  }
  await page.locator("#findInBook").press("Enter");
  await expect(page.locator("#findInBookStatus")).toHaveText("2 of 2");
  await page.locator("#findInBook").press("Shift+Enter");
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  await expect(page.locator("#bookOutlineWrap")).toBeHidden();

  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("2 of 2");
  await expect(page.locator(".kf-find-hit")).toContainText("Alpha last");
  await expect(page.locator("#deviceBookContent p").first()).toHaveAttribute("aria-current", "page");

  await page.locator("#findInBook").fill("beta");
  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 1");
  await expect(page.locator(".kf-find-hit")).toContainText("Beta only");

  await page.locator("#findInBook").fill("alpha");
  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  await page.locator("#deviceBookContent p").first().evaluate((paragraph) => {
    paragraph.textContent = "Gamma first.";
    paragraph.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: "Gamma first.",
    }));
  });
  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 1");
  await expect(page.locator(".kf-find-hit")).toContainText("Alpha last");

  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#fileInput").setInputFiles({
    name: "replacement.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Gamma replacement only."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );
  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("No matches in this book.");
  await expect(page.locator(".kf-find-hit")).toHaveCount(0);

  await page.locator("#findInBook").fill("gamma");
  await page.locator("#findInBookNext").click();
  await expect(page.locator(".kf-find-hit")).toHaveAttribute("aria-current", "location");
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  const archive = await JSZip.loadAsync(await readFile(await download.path()));
  const chapter = await archive.file("OEBPS/chapter-1.xhtml").async("string");
  expect(chapter).not.toContain("kf-find-hit");
  expect(chapter).not.toContain('aria-current="location"');
  expect(chapter).not.toContain("data-kf-find-original-current");
});

test("announces text size and margin slider values in pt and mm", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");

  const fontSlider = page.locator("#deviceFontSize");
  const marginSlider = page.locator("#deviceMargin");
  const fontValue = page.locator("#deviceFontValue");
  const marginValue = page.locator("#deviceMarginValue");

  await expect(fontSlider).toHaveAttribute("aria-valuetext", "10 pt");
  await expect(marginSlider).toHaveAttribute("aria-valuetext", "8 mm");
  await expect(fontValue).toHaveText("10 pt");
  await expect(marginValue).toHaveText("8 mm");

  await fontSlider.focus();
  await fontSlider.press("ArrowRight");
  await expect(fontSlider).toHaveAttribute("aria-valuetext", "11 pt");
  await expect(fontValue).toHaveText("11 pt");

  await marginSlider.focus();
  await marginSlider.press("ArrowRight");
  await expect(marginSlider).toHaveAttribute("aria-valuetext", "9 mm");
  await expect(marginValue).toHaveText("9 mm");

  expect(await fontSlider.getAttribute("aria-valuetext")).toBe((await fontValue.textContent())?.trim());
  expect(await marginSlider.getAttribute("aria-valuetext")).toBe((await marginValue.textContent())?.trim());
});

test("re-applies Find-in-book after font and margin geometry refresh", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "find-geometry.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Alpha first.\n\nBeta only.\n\nAlpha last."),
  });
  await expect(page.locator("#status")).toHaveText(
    "TXT ready · editable · Kobo Libra Colour",
  );

  await page.locator("#findInBook").fill("alpha");
  await page.locator("#findInBookNext").click();
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  await expect(page.locator(".kf-find-hit")).toContainText("Alpha first");

  await page.locator("#deviceFontSize").evaluate((el) => {
    el.value = "4.4";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  await expect(page.locator(".kf-find-hit")).toHaveCount(1);
  await expect(page.locator(".kf-find-hit")).toContainText("Alpha first");

  await page.locator("#deviceMargin").evaluate((el) => {
    el.value = "5";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#findInBookStatus")).toHaveText("1 of 2");
  await expect(page.locator(".kf-find-hit")).toContainText("Alpha first");

  // Mode switch rebuilds without preserveFind and must clear hits.
  await page.locator('[data-mode="html"]').click();
  await page.locator('[data-mode="edit"]').click();
  await expect(page.locator(".kf-find-hit")).toHaveCount(0);
  await expect(page.locator("#findInBookStatus")).toHaveText("");
  await expect(page.locator("#findInBook")).toHaveValue("alpha");
});

test("keeps Diff editable and exports the Diff-mode revision", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");

  await page.locator("#fileInput").setInputFiles({
    name: "diff-edit.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Original browser smoke text."),
  });

  const preview = page.locator("#deviceBookContent");
  await expect(preview).toHaveAttribute("contenteditable", "true");
  await preview.evaluate((element) => {
    const paragraph = element.querySelector("p");
    if (!paragraph) throw new Error("TXT preview did not contain an editable paragraph");
    paragraph.textContent = "Edited before opening Diff.";
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: "Edited before opening Diff.",
    }));
  });

  await page.locator('[data-mode="diff"]').click();
  await expect(preview).toHaveAttribute("contenteditable", "true");
  await expect(preview).toHaveClass(/kf-diffing/);
  await expect(page.locator("#editToolbar")).not.toHaveClass(/hidden/);
  await expect(preview).toContainText("Edited before opening Diff.");

  await preview.evaluate((element) => {
    const paragraph = element.querySelector("p");
    if (!paragraph) throw new Error("Diff preview did not keep an editable paragraph");
    paragraph.textContent = "Edited inside Diff mode.";
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: "Edited inside Diff mode.",
    }));
  });
  await expect(page.locator("#editedBadge")).toBeVisible();
  const diffChange = page.locator("#diffBody .diff-hunk").first();
  await expect(diffChange).toBeVisible();
  await diffChange.click();
  await expect(preview.locator(".kf-edit-jump")).toBeVisible();
  await preview.locator(".kf-edit-jump").evaluate((highlighted) => {
    highlighted.removeAttribute("id");
    highlighted.removeAttribute("data-diff");
  });

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  const archive = await JSZip.loadAsync(await readFile(downloadPath));
  const chapter = await archive.file("OEBPS/chapter-1.xhtml").async("string");
  expect(chapter).toContain("Edited inside Diff mode.");
  expect(chapter).not.toContain("kf-tc-del");
  expect(chapter).not.toContain("kf-tc-block");
  expect(chapter).not.toContain("kf-edit-jump");
  expect(chapter).not.toContain("Original browser smoke text.");
});

test("imports DOCX fidelity, preserves verse prose, and exports an edit", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles(docxFixturePath);

  const preview = page.locator("#deviceBookContent");
  await expect(page.locator("#status")).toHaveText(
    "DOCX ready · editable · Kobo Libra Colour",
  );
  await expect(preview).toContainText(
    "And your children shall be shepherds in the wilderness forty years",
  );
  await expect(preview).toContainText("So Near Yet So Far");
  await expect(preview).toContainText("Discussion questions:");
  await expect(page.locator("#statWords")).toHaveText("1,209 words");
  await expect(page.locator("#statRead")).toHaveText("6 min read");
  await expect(page.locator("#statPages")).toHaveText(/^\d+ Kobo pages?$/);
  const sourceBuffer = await readFile(docxFixturePath);
  const sourceArchive = await JSZip.loadAsync(sourceBuffer);
  const sourceXml = await sourceArchive.file("word/document.xml").async("string");
  const sourceCharacterStream = await page.evaluate((xml) => {
    const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    return Array.from(doc.getElementsByTagNameNS(wordNamespace, "p"))
      .map((paragraph) => (
        Array.from(paragraph.getElementsByTagNameNS(wordNamespace, "t"))
          .map((text) => text.textContent || "")
          .join("")
      ))
      .join("")
      .replace(/\s+/g, "");
  }, sourceXml);
  const previewCharacterStream = await preview.evaluate((element) => (
    (element.textContent || "").replace(/\s+/g, "")
  ));
  expect(
    previewCharacterStream,
    "the browser import must retain the fixture's complete character stream",
  ).toBe(sourceCharacterStream);
  const verse33Preserved = await preview.evaluate((element) => (
    Array.from(element.querySelectorAll('sup.kf-verse-num[data-kf-verse="33"]'))
      .some((marker) => {
        let following = "";
        let node = marker.nextSibling;
        while (node && following.length < 180) {
          following += node.textContent || "";
          node = node.nextSibling;
        }
        return /And your children shall be shepherds/.test(following);
      })
  ));
  expect(verse33Preserved).toBe(true);

  await openBookDetails(page);
  await page.locator("#bookTitle").fill("DOCX Browser Fidelity");
  await preview.evaluate((element) => {
    const paragraph = Array.from(element.querySelectorAll("p")).find((candidate) => (
      candidate.textContent?.includes("Discussion questions:")
    ));
    if (!paragraph) throw new Error("DOCX preview did not retain discussion questions");
    paragraph.textContent = "Discussion questions: browser-export verified.";
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: "browser-export verified",
    }));
  });
  await expect(page.locator("#editedBadge")).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("docx-browser-fidelity.epub");
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();

  const archive = await JSZip.loadAsync(await readFile(downloadPath));
  const chapter = await archive.file("OEBPS/chapter-1.xhtml").async("string");
  const packageDocument = await archive.file("OEBPS/content.opf").async("string");
  expect(chapter).toContain(
    "And your children shall be shepherds in the wilderness forty years",
  );
  expect(chapter).toContain("So Near Yet So Far");
  expect(chapter).toContain("Discussion questions: browser-export verified.");
  expect(chapter).toContain('class="kf-verse-num"');
  expect(chapter).toContain('data-kf-verse="33"');
  expect(packageDocument).toContain("<dc:title>DOCX Browser Fidelity</dc:title>");
});

test("retains DOCX underline and intentional writing space in EPUB", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "study-formatting.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: await studyFormattingDocxBuffer(),
  });

  const preview = page.locator("#deviceBookContent");
  await expect(page.locator("#status")).toHaveText(
    "DOCX ready · editable · Kobo Libra Colour",
  );
  await expect(preview.locator("u")).toHaveText("Underlined study prompt");
  await expect(preview.locator(".kf-note-space")).toHaveAttribute(
    "data-space-lines",
    "4",
  );
  await expect(page.locator("#diagnostics")).toContainText(
    "1 blank writing region retained",
  );

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  const archive = await JSZip.loadAsync(await readFile(await download.path()));
  const chapter = await archive.file("OEBPS/chapter-1.xhtml").async("string");
  expect(chapter).toContain("<u>Underlined study prompt</u>");
  expect(chapter).toContain("kf-note-space kf-space-4");
});

test("retries a stalled PDF.js import and exports the PDF", async ({ page }, testInfo) => {
  testInfo.setTimeout(60_000);
  await routeLocalPdfJs(page);
  // Leave the original request pending even while the retry converts the PDF.
  await page.route(PDFJS_MODULE_URL, () => {});
  await page.addInitScript(() => {
    const schedule = window.setTimeout;
    window.setTimeout = (callback, delay, ...args) => {
      if (delay === 12000 && !window.expirePdfLoad) {
        window.expirePdfLoad = () => callback(...args);
        return schedule(callback, 60000, ...args);
      }
      return schedule(callback, delay, ...args);
    };
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  const file = join(realDocumentsDir, "Numbers 20-21 Sermon Outline.pdf");
  const input = page.locator("#fileInput");
  const first = page.waitForRequest(PDFJS_MODULE_URL);
  await input.setInputFiles(file);
  await first;
  await page.evaluate(() => window.expirePdfLoad());
  const message = "PDF converter could not load. Check your connection, then try again.";
  await expect(page.locator("#status")).toHaveText(message);
  const errors = runtimeErrors.get(page);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("console: [KoboForge]");
  expect(errors[0]).toContain(message);
  errors.shift();

  const retry = page.waitForRequest(PDFJS_MODULE_URL + "?retry=1");
  const worker = page.waitForRequest(PDFJS_WORKER_URL + "?retry=1");
  await input.setInputFiles(file);
  await Promise.all([retry, worker]);
  await expect(page.locator("#status")).toHaveText("PDF ready · editable · Kobo Libra Colour", {
    timeout: 30_000,
  });
  const { chapter } = await downloadPublication(page);
  expect(chapter).toContain("kf-pdf-page");
  const text = await page.evaluate((html) => (
    new DOMParser().parseFromString(html, "application/xhtml+xml").documentElement.textContent
  ), chapter);
  expect(normalizeDocumentText(text)).toContain("Discussion Questions");
});

test("keeps single-column PDF words ordered and correctly spaced in EPUB", async ({ page }) => {
  await routeStubPdfJs(page, pdfFidelityModuleSource());
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "pdf-reading-order.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% browser fidelity stub\n"),
  });

  const preview = page.locator("#deviceBookContent");
  await expect(page.locator("#status")).toHaveText(
    "PDF ready · editable · Kobo Libra Colour",
  );
  await expect(preview).toContainText("1 And every source word remains in order.");
  await expect(preview).toContainText("The LORD continues without losing a word.");
  await expect(preview.locator("[data-pdf-column]")).toHaveCount(0);
  await expect(preview.locator(".kf-pdf-block").first()).toHaveClass(/kf-align-left/);
  const outlinePage = preview.locator('.kf-pdf-page[data-source-page="2"]');
  await expect(outlinePage.locator(":scope > ol")).toHaveCount(1);
  await expect(outlinePage.locator("ol ol")).toHaveCount(1);
  await expect(outlinePage.locator(".kf-note-space")).toHaveCount(2);
  await expect(outlinePage.locator("li").nth(1)).toContainText(
    "Death: first study point",
  );
  await expect(outlinePage.locator("li").nth(1)).not.toContainText("a)");
  await expect(page.locator("#diagnostics")).toContainText(
    "2 blank writing regions retained",
  );
  const previewText = (await preview.textContent()) || "";
  for (let index = 1; index <= 8; index += 1) {
    expect(previewText.indexOf(`Full width sentence ${index}`)).toBeLessThan(
      previewText.indexOf(`Indented continuation ${index}`),
    );
    if (index < 8) {
      expect(previewText.indexOf(`Indented continuation ${index}`)).toBeLessThan(
        previewText.indexOf(`Full width sentence ${index + 1}`),
      );
    }
  }

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  const archive = await JSZip.loadAsync(await readFile(await download.path()));
  const chapter = await archive.file("OEBPS/chapter-1.xhtml").async("string");
  const chapterText = chapter.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  expect(chapterText).toContain("1 And every source word remains in order.");
  expect(chapterText).toContain("The LORD continues without losing a word.");
  expect(chapter).toContain("kf-note-space kf-space-3");
  expect(chapter).not.toContain("data-pdf-column");
});

test("keeps PDF poetry lineation and folds floating verse numbers into prose", async ({ page }) => {
  await routeStubPdfJs(page, pdfReadabilityModuleSource());
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "pdf-reader-refinements.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% readability fixture\n"),
  });

  await expect(page.locator("#status")).toHaveText(
    "PDF ready · editable · Kobo Libra Colour",
  );
  const preview = page.locator("#deviceBookContent");
  const poem = preview.locator('.kf-pdf-page[data-source-page="1"] p').first();
  await expect(poem.locator("br")).toHaveCount(3);
  await expect(poem).toContainText("Grace taught my heart to fear");
  const versePage = preview.locator('.kf-pdf-page[data-source-page="2"]');
  await expect(versePage.locator('sup.kf-verse-num[data-kf-verse="2"]')).toHaveCount(1);
  await expect(versePage).toContainText(
    "After the plague, the LORD said to Moses 2 and to Eleazar the son of Aaron, the priest.",
  );

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  const download = await downloadPromise;
  const archive = await JSZip.loadAsync(await readFile(await download.path()));
  const chapter = await archive.file("OEBPS/chapter-1.xhtml").async("string");
  expect((chapter.match(/<br\s*\/?\s*>/g) || []).length).toBeGreaterThanOrEqual(3);
  expect(chapter).toContain('class="kf-verse-num"');
  expect(chapter).toContain('data-kf-verse="2"');
});

test("restores sanitized last Kobo prefs before first preview paint", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("koboforge-device-v1", JSON.stringify({
      device: "sage",
      deviceOrientation: "landscape",
      deviceFontSize: 4.2,
      deviceMargin: 12,
      deviceChrome: false,
    }));
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSelect")).toHaveValue("sage");
  await expect(page.locator("#deviceOrientation")).toHaveValue("landscape");
  await expect(page.locator("#deviceFontSize")).toHaveValue("4.2");
  await expect(page.locator("#deviceMargin")).toHaveValue("12");
  await expect(page.locator("#deviceChrome")).not.toBeChecked();
  await expect(page.locator("#devicePhysicalSpec")).toContainText("landscape");
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
});

test("rejects invalid stored device prefs and keeps defaults", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("koboforge-device-v1", JSON.stringify({
      device: "not-a-kobo",
      deviceOrientation: "upside-down",
      deviceFontSize: 99,
      deviceMargin: -4,
      deviceChrome: "yes",
    }));
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSelect")).toHaveValue("libra-colour");
  await expect(page.locator("#deviceOrientation")).toHaveValue("portrait");
  await expect(page.locator("#deviceFontSize")).toHaveValue("4.8");
  await expect(page.locator("#deviceMargin")).toHaveValue("3");
  await expect(page.locator("#deviceChrome")).toBeChecked();
});

test("fails closed when stored device prefs cannot be parsed", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("koboforge-device-v1", "{not-json");
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSelect")).toHaveValue("libra-colour");
  await expect(page.locator("#deviceOrientation")).toHaveValue("portrait");
  await expect(page.locator("#deviceFontSize")).toHaveValue("3.6");
  await expect(page.locator("#deviceMargin")).toHaveValue("8");
  await expect(page.locator("#deviceChrome")).toBeChecked();
});

test("remembers the last Kobo after reload and names export stages", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.locator("#deviceSelect").selectOption("elipsa-2e");
  await page.locator("#deviceOrientation").selectOption("landscape");
  await page.locator("#deviceFontSize").evaluate((el) => {
    el.value = "4.4";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#deviceMargin").evaluate((el) => {
    el.value = "5";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#deviceChrome").uncheck();

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSelect")).toHaveValue("elipsa-2e");
  await expect(page.locator("#deviceOrientation")).toHaveValue("landscape");
  await expect(page.locator("#deviceFontSize")).toHaveValue("4.4");
  await expect(page.locator("#deviceMargin")).toHaveValue("5");
  await expect(page.locator("#deviceChrome")).not.toBeChecked();

  await page.locator("#fileInput").setInputFiles({
    name: "stage-progress.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Export stage progress text."),
  });
  await expect(page.locator("#downloadBtn")).toBeEnabled();

  const seen = await page.evaluate(() => {
    window.__kfExportStages = [];
    window.__kfProgressAnnouncements = [];
    const label = document.getElementById("progressLabel");
    const status = document.getElementById("status");
    const progress = document.getElementById("progressWrap");
    const note = (value) => {
      const text = String(value || "").trim();
      if (text && window.__kfExportStages[window.__kfExportStages.length - 1] !== text) {
        window.__kfExportStages.push(text);
      }
    };
    const observer = new MutationObserver(() => {
      note(label?.textContent);
      note(status?.textContent);
      const announcement = progress?.getAttribute("aria-valuetext") || "";
      if (
        announcement
        && window.__kfProgressAnnouncements[window.__kfProgressAnnouncements.length - 1] !== announcement
      ) {
        window.__kfProgressAnnouncements.push(announcement);
      }
    });
    if (label) observer.observe(label, { childList: true, characterData: true, subtree: true });
    if (status) observer.observe(status, { childList: true, characterData: true, subtree: true });
    if (progress) observer.observe(progress, { attributes: true, attributeFilter: ["aria-valuenow", "aria-valuetext"] });
    return true;
  });
  expect(seen).toBe(true);

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#downloadBtn").click();
  await downloadPromise;
  const stages = await page.evaluate(() => window.__kfExportStages || []);
  expect(stages).toEqual(expect.arrayContaining(["Images", "Package", "ZIP"]));
  const announcements = await page.evaluate(() => window.__kfProgressAnnouncements || []);
  expect(announcements).toEqual(expect.arrayContaining([
    "Images, 25%",
    "Package, 60%",
    "ZIP, 85%",
    "Done, 100%",
  ]));
  await expect(page.locator("#status")).toHaveAttribute("role", "status");
  await expect(page.locator("#status")).toHaveAttribute("aria-live", "polite");
  await expect(page.locator("#progressWrap")).toHaveAttribute("role", "progressbar");
  await expect(page.locator("#progressWrap")).toHaveAttribute("aria-valuenow", "100");
  await expect(page.locator("#progressWrap")).toHaveAttribute("aria-valuetext", "Done, 100%");
  await expect(page.locator("#status")).toContainText(/EPUB downloaded|Reflowable EPUB ready/);
});

test("rejects remote chapter images without emitting a partial EPUB", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "remote-image.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("A self-contained book cannot depend on a remote image."),
  });
  await expect(page.locator("#downloadBtn")).toBeEnabled();

  await page.locator("#deviceBookContent").evaluate((element) => {
    const image = document.createElement("img");
    image.src = "https://private.example.test/remote.png?token=secret";
    image.alt = "Remote fixture";
    element.appendChild(image);
    element.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });

  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await page.locator("#downloadBtn").click();
  await expect(page.locator("#status")).toHaveText(
    "Embedded image 1 references a remote URL. Save and paste or drop the image into the book, or remove it, then download again.",
  );
  await expect(page.locator("#status")).not.toContainText("private.example.test");
  await page.waitForTimeout(100);
  expect(downloads).toBe(0);
});

test("rejects remote CSS resources without emitting a partial EPUB", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "remote-background.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("A CSS resource can make an EPUB network-dependent."),
  });
  await expect(page.locator("#downloadBtn")).toBeEnabled();

  await page.locator("#deviceBookContent p").first().evaluate((paragraph) => {
    paragraph.style.backgroundImage = "url('https://private.example.test/background.png?token=secret')";
    paragraph.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });

  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await page.locator("#downloadBtn").click();
  await expect(page.locator("#status")).toHaveText(
    "EPUB chapter references a remote resource. Save and paste or drop it into the book, or remove it, then download again.",
  );
  await expect(page.locator("#status")).not.toContainText("private.example.test");
  await expect(page.locator("#status")).not.toContainText("secret");
  await page.waitForTimeout(100);
  expect(downloads).toBe(0);
});

test("keeps active HTML source inert and discardable", async ({ page }) => {
  const privateRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("private.example.test")) privateRequests.push(request.url());
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "active-html.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Original local-only chapter."),
  });
  await page.locator('[data-mode="html"]').click();
  await page.locator("#bodyHtmlSource").fill(
    '<p>Unsafe draft.</p><iframe src="https://private.example.test/frame?token=secret"></iframe>',
  );

  await page.locator("#applyHtmlBtn").click();
  await expect(page.locator("#status")).toHaveText(
    "EPUB chapter contains unsupported active content. Remove media, frames, scripts, objects, or imported resources, then download again.",
  );
  await expect(page.locator("#bodyHtmlSource")).toBeVisible();
  expect(privateRequests).toEqual([]);

  let downloads = 0;
  page.on("download", () => {
    downloads += 1;
  });
  await page.locator("#downloadBtn").click();
  await expect(page.locator("#status")).toContainText("unsupported active content");
  await page.waitForTimeout(100);
  expect(downloads).toBe(0);
  expect(privateRequests).toEqual([]);

  await page.locator("#cancelHtmlBtn").click();
  await expect(page.locator("#deviceBookContent")).toContainText("Original local-only chapter.");
  await expect(page.locator("#deviceBookContent iframe")).toHaveCount(0);
  expect(privateRequests).toEqual([]);
});


test("cancels image batches between reads and accepts the next import", async ({ page }) => {
  await page.addInitScript(() => {
    const original = FileReader.prototype.readAsDataURL;
    window.imageReads = [];
    FileReader.prototype.readAsDataURL = function (file) {
      window.imageReads.push(file.name);
      setTimeout(() => original.call(this, file), 350);
    };
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles([
    { name: "first.png", mimeType: "image/png", buffer: PNG_1x1 },
    { name: "second.png", mimeType: "image/png", buffer: PNG_1x1 },
  ]);
  await expect.poll(() => page.evaluate(() => window.imageReads.length)).toBe(1);
  await page.locator("#cancelImportBtn").click();
  await expect(page.locator("#status")).toHaveText("Import cancelled.");
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.imageReads)).toEqual(["first.png"]);
  await page.locator("#fileInput").setInputFiles({
    name: "next.txt", mimeType: "text/plain", buffer: Buffer.from("Fresh import after cancellation."),
  });
  await expect(page.locator("#downloadBtn")).toBeEnabled();
  await expect(page.locator("#deviceBookContent")).toContainText("Fresh import after cancellation.");
});


test("cancels an active image reader and preserves the previous book", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({ name: "keep.txt", mimeType: "text/plain", buffer: Buffer.from("Keep this book unchanged.") });
  await expect(page.locator("#downloadBtn")).toBeEnabled();
  await page.evaluate(() => {
    window.__readerAborts = 0;
    window.FileReader = class {
      readAsDataURL() { this.readyState = 1; }
      abort() { window.__readerAborts += 1; this.readyState = 2; this.onabort?.(); }
    };
  });
  await page.locator("#fileInput").setInputFiles({ name: "slow.png", mimeType: "image/png", buffer: PNG_1x1 });
  await page.locator("#cancelImportBtn").click();
  await expect.poll(() => page.evaluate(() => window.__readerAborts)).toBe(1);
  await expect(page.locator("#status")).toHaveText("Import cancelled. The open book is unchanged.");
  await expect(page.locator("#deviceBookContent")).toContainText("Keep this book unchanged.");
  await expect(page.locator("#downloadBtn")).toBeEnabled();
});

test('pastes two clipboard images without treating their indexes as import identities', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#deviceSpec')).not.toHaveText('—');
  await page.locator('#fileInput').setInputFiles({name:'paste.txt', mimeType:'text/plain', buffer:Buffer.from('Keep this paragraph.')});
  await expect(page.locator('#deviceBookContent')).toContainText('Keep this paragraph.');
  await page.locator('#deviceBookContent').evaluate((editor, bytes) => {
    editor.focus();
    const files = [new File([new Uint8Array(bytes)], 'one.png', {type:'image/png'}), new File([new Uint8Array(bytes)], 'two.png', {type:'image/png'})];
    const event = new Event('paste', {bubbles:true, cancelable:true});
    Object.defineProperty(event, 'clipboardData', {value:{items:files.map(file => ({kind:'file',type:file.type,getAsFile:()=>file})),getData:()=>''}});
    editor.dispatchEvent(event);
  }, [...PNG_1x1]);
  await expect(page.locator('#deviceBookContent img')).toHaveCount(2);
  await expect(page.locator('#deviceBookContent')).toContainText('Keep this paragraph.');
  await expect(page.locator('#downloadBtn')).toBeEnabled();
});

test('authors image descriptions and decoration through undo, backup, recovery and EPUB', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#deviceSpec')).not.toHaveText('—');
  await page.locator('#fileInput').setInputFiles([
    { name: 'first.png', mimeType: 'image/png', buffer: PNG_1x1 },
    { name: 'second.png', mimeType: 'image/png', buffer: PNG_1x1 }
  ]);
  const images = page.locator('#deviceBookContent img');
  await expect(images).toHaveCount(2);
  const original = await images.first().getAttribute('alt');
  await images.first().click();
  await expect(page.getByRole('textbox', { name: 'Image description', exact: true })).toHaveValue(original);
  await page.locator('#imageDescription').fill('');
  await page.locator('#saveImageDescriptionBtn').click();
  await expect(page.locator('#imageDescriptionStatus')).toContainText('Enter a description');
  await expect(page.locator('#imageDescription')).toBeFocused();
  await expect(images.first()).toHaveAttribute('alt', original);
  const description = 'A diagram: "Grace & truth" <together>.';
  await page.locator('#imageDescription').fill(description);
  await page.locator('#saveImageDescriptionBtn').click();
  await expect(images.first()).toHaveAttribute('alt', description);
  await expect(images.first()).toHaveAccessibleName(description);
  await page.locator('#undoEditBtn').click();
  await expect(images.first()).toHaveAttribute('alt', original);
  await expect(page.locator('#imageDescriptionControls')).toBeHidden();
  await page.locator('#redoEditBtn').click();
  await expect(images.first()).toHaveAttribute('alt', description);
  await images.nth(1).click();
  await page.locator('#imageDecorative').check();
  await expect(page.locator('#imageDescription')).toBeDisabled();
  await page.locator('#saveImageDescriptionBtn').click();
  await expect(images.nth(1)).toHaveAttribute('alt', '');
  await page.locator('#undoEditBtn').click();
  await expect(images.nth(1)).not.toHaveAttribute('alt', '');
  await page.locator('#redoEditBtn').click();
  await expect(images.nth(1)).toHaveAttribute('alt', '');
  await images.first().click();
  await expect(page.locator('#imageDescription')).toHaveValue(description);
  await expect(page.locator('#imageDecorative')).not.toBeChecked();

  await page.locator('#deviceSelect').selectOption('sage');
  await expect(page.locator('#status')).toContainText('Kobo Sage');
  await expect(images.first()).toHaveAttribute('alt', description);
  await expect(images.nth(1)).toHaveAttribute('alt', '');
  await expect(page.locator('#draftRecoveryStatus')).toContainText('Recovery draft saved locally');
  const backupDownload = page.waitForEvent('download');
  await page.locator('#downloadBackupBtn').click();
  const backup = await backupDownload;
  const backupPath = await backup.path();
  const backupBytes = await readFile(backupPath);
  expect(backupBytes.toString()).toContain('Grace &amp; truth');

  await page.reload();
  await page.locator('#restoreDraftBtn').click();
  await expect(images.first()).toHaveAttribute('alt', description);
  await expect(images.nth(1)).toHaveAttribute('alt', '');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#backupFileInput').setInputFiles({
    name: 'described.koboforge.json', mimeType: 'application/json', buffer: backupBytes
  });
  await expect(page.locator('#status')).toContainText('restored from backup');
  await expect(images.first()).toHaveAttribute('alt', description);
  await expect(images.nth(1)).toHaveAttribute('alt', '');
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#downloadBtn').click();
  const archive = await JSZip.loadAsync(await readFile(await (await downloadPromise).path()));
  const chapters = await Promise.all(Object.keys(archive.files)
    .filter(name => /^OEBPS\/chapter-\d+\.xhtml$/.test(name))
    .map(name => archive.file(name).async('string')));
  const alternatives = await page.evaluate(chapters => chapters.flatMap(html => {
    const doc = new DOMParser().parseFromString(html, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) throw new Error('Malformed exported XHTML');
    return Array.from(doc.querySelectorAll('img'), image => image.getAttribute('alt'));
  }), chapters);
  expect(alternatives).toEqual([description, '']);
});

test('edits a decorative image on a compact phone and preserves it when copied', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#deviceSpec')).not.toHaveText('—');
  await page.locator('#fileInput').setInputFiles({ name: 'border.png', mimeType: 'image/png', buffer: PNG_1x1 });
  const image = page.locator('#deviceBookContent img');
  await expect(image).toHaveCount(1);
  await image.click();
  await page.locator('#imageDecorative').check();
  await page.locator('#saveImageDescriptionBtn').click();
  await expect(image).toHaveAttribute('alt', '');
  await page.locator('#imageCopyBtn').click();
  await page.locator('#imagePasteBtn').click();
  await expect(page.locator('#deviceBookContent img')).toHaveCount(2);
  for (const copy of await page.locator('#deviceBookContent img').all()) {
    await expect(copy).toHaveAttribute('alt', '');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normaliseWhitespace(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

// H1/H2/H3 glyphs are aria-hidden. innerText still sees them, but they are not
// the accessible name, so only text outside aria-hidden counts as a visible name.
async function visibleButtonText(button) {
  const rendered = normaliseWhitespace(await button.innerText());
  if (!rendered) return "";
  const exposed = await button.evaluate((element) => {
    const parts = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if (!node.parentElement?.closest("[aria-hidden='true']")) parts.push(node.textContent || "");
      node = walker.nextNode();
    }
    return parts.join("");
  });
  return normaliseWhitespace(exposed);
}

test("buttons expose accessible names", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#deviceSpec")).not.toHaveText("—");
  await page.locator("#fileInput").setInputFiles({
    name: "notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Field notes\n\nA short paragraph for the editor toolbar.\n"),
  });
  await expect(page.locator("#status")).toHaveText(
    "Markdown ready · editable · Kobo Libra Colour",
  );
  await expect(page.locator("#editToolbar")).toBeVisible();

  const buttons = page.locator("button:visible");
  const buttonCount = await buttons.count();
  let iconOnlyCount = 0;
  let visibleTextCount = 0;
  for (let i = 0; i < buttonCount; i += 1) {
    const button = buttons.nth(i);
    const visibleText = await visibleButtonText(button);
    const id = (await button.getAttribute("id")) || "";
    if (!visibleText) {
      iconOnlyCount += 1;
      await expect(button, `icon-only button ${i}${id ? ` #${id}` : ""}`).toHaveAccessibleName(/\S/);
    } else {
      visibleTextCount += 1;
      await expect(
        button,
        `visible-text button ${i}${id ? ` #${id}` : ""} "${visibleText}"`,
      ).toHaveAccessibleName(new RegExp(escapeRegExp(visibleText), "i"));
    }
  }

  expect(iconOnlyCount).toBeGreaterThanOrEqual(20);
  test.info().annotations.push(
    { type: "icon-only buttons", description: String(iconOnlyCount) },
    { type: "visible-text buttons", description: String(visibleTextCount) },
    { type: "visible buttons", description: String(buttonCount) },
  );

  await page.locator("#insertTableBtn").click();
  await expect(page.locator("#tablePicker")).toBeVisible();
  const cells = page.locator(".table-picker-cell");
  const cellCount = await cells.count();
  expect(cellCount).toBeGreaterThan(0);
  for (let i = 0; i < cellCount; i += 1) {
    await expect(cells.nth(i), `table picker cell ${i}`).toHaveAccessibleName(/\S/);
  }
  test.info().annotations.push(
    { type: "table picker cells", description: String(cellCount) },
  );
  await page.keyboard.press("Escape");
  await expect(page.locator("#tablePicker")).toBeHidden();
});


test('selected images survive composition and consumed deletion keys', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#deviceSpec')).not.toHaveText('—');
  await page.locator('#fileInput').setInputFiles({ name: 'keep.png', mimeType: 'image/png', buffer: PNG_1x1 });
  const image = page.locator('#deviceBookContent img');
  await expect(image).toHaveCount(1);
  await image.click();
  for (const key of ['Delete', 'Backspace']) {
    for (const extra of [{isComposing:true}, {keyCode:229}, {prevented:true}]) {
      await image.evaluate((img, {key, extra}) => {
        const event = new KeyboardEvent('keydown', {key,bubbles:true,cancelable:true,...extra});
        if (extra.prevented) event.preventDefault();
        img.dispatchEvent(event);
      }, {key, extra});
      await expect(image).toHaveCount(1);
    }
  }
  await image.press('Delete');
  await expect(image).toHaveCount(0);
  await page.locator('#undoEditBtn').click();
  await expect(image).toHaveCount(1);
});

test('discards an image paste that finishes after replacing the book', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#deviceSpec')).not.toHaveText('—');
  await page.locator('#fileInput').setInputFiles({ name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('Original book.') });
  await expect(page.locator('#deviceBookContent')).toContainText('Original book.');
  await page.locator('#deviceBookContent').evaluate((editor, bytes) => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function(blob) {
      window.__releasePaste = () => read.call(this, blob);
    };
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    const file = new File([new Uint8Array(bytes)], 'delayed.png', { type: 'image/png' });
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: {
      items: [{ kind: 'file', type: file.type, getAsFile: () => file }], getData: () => '',
    } });
    editor.dispatchEvent(event);
    FileReader.prototype.readAsDataURL = read;
  }, [...PNG_1x1]);
  await page.locator('#fileInput').setInputFiles({ name: 'replacement.txt', mimeType: 'text/plain', buffer: Buffer.from('Replacement book stays clean.') });
  await expect(page.locator('#deviceBookContent')).toContainText('Replacement book stays clean.');
  await page.evaluate(() => window.__releasePaste());
  // A rendering turn lets FileReader, image decoding and the paste continuation settle.
  await page.waitForTimeout(300);
  await expect(page.locator('#deviceBookContent img')).toHaveCount(0);
  await expect(page.locator('#deviceBookContent')).toContainText('Replacement book stays clean.');
  await expect(page.locator('#status')).not.toContainText('image added');
});

test('keeps edits made while device images are being retargeted', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#deviceSpec')).not.toHaveText('—');
  await page.locator('#fileInput').setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: PNG_1x1 });
  await expect(page.locator('#deviceBookContent img')).toHaveCount(1);
  await page.evaluate(() => {
    const request = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => {
      window.requestAnimationFrame = request;
      window.__releaseRetarget = () => request.call(window, callback);
      return 0;
    };
    const device = document.querySelector('#deviceSelect');
    device.value = 'sage';
    device.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('#deviceBookContent').evaluate((editor) => {
    const paragraph = document.createElement('p');
    paragraph.textContent = 'An edit made while images are optimizing.';
    editor.append(paragraph);
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  });
  await page.evaluate(() => window.__releaseRetarget());
  await expect(page.locator('#status')).toContainText('ready · editable · Kobo Sage');
  await expect(page.locator('#deviceBookContent')).toContainText('An edit made while images are optimizing.');
  await expect(page.locator('#deviceBookContent img')).toHaveCount(1);
});


test('ignores a backup read completed after importing another book', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#deviceSpec')).not.toHaveText('—');
  await page.locator('#fileInput').setInputFiles({ name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('Original backup book.') });
  await expect(page.locator('#deviceBookContent')).toContainText('Original backup book.');
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#downloadBackupBtn').click();
  const backup = await readFile(await (await downloadPromise).path());
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = function() {
      if (!this.name.endsWith('.koboforge.json')) return read.call(this);
      return new Promise(resolve => { window.__releaseBackup = async () => resolve(await read.call(this)); });
    };
  });
  await page.locator('#backupFileInput').setInputFiles({ name: 'delayed.koboforge.json', mimeType: 'application/json', buffer: backup });
  await page.locator('#fileInput').setInputFiles({ name: 'replacement.txt', mimeType: 'text/plain', buffer: Buffer.from('The newer book stays open.') });
  await expect(page.locator('#deviceBookContent')).toContainText('The newer book stays open.');
  let prompts = 0;
  page.on('dialog', dialog => { prompts++; return dialog.accept(); });
  await page.evaluate(() => window.__releaseBackup());
  await page.waitForTimeout(200);
  await expect(page.locator('#deviceBookContent')).toContainText('The newer book stays open.');
  expect(prompts).toBe(0);
});
