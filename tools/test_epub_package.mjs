import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import {
    assertChapterMarkupCanRenderLocally,
    buildReflowableEpubArchive,
    buildReflowablePublicationFiles,
    generateEpubArchive
} from '../js/epub-package.js';

const identifier = 'urn:uuid:reflowable-fixture';
const imageBytes = new Uint8Array(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
));
const files = buildReflowablePublicationFiles({
    title: 'Reflowable & Tested',
    author: 'KoboForge',
    lang: 'en',
    identifier,
    modified: '2026-08-09T00:00:00Z',
    chapters: [
        { title: 'Opening', html: '<h1>Opening</h1><p>First chapter.</p>' },
        { title: 'Images', html: '<h1>Images</h1><p><img src="images/image-1.png" alt="Test"/></p>' }
    ],
    assets: [
        { id: 'image-1', fileName: 'image-1.png', mediaType: 'image/png', bytes: imageBytes }
    ]
});

assert.equal(files.get('mimetype'), 'application/epub+zip');
assert.match(files.get('META-INF/container.xml'), /full-path="OEBPS\/content\.opf"/);
const opf = files.get('OEBPS/content.opf');
assert.match(opf, /<dc:identifier id="bookid">urn:uuid:reflowable-fixture<\/dc:identifier>/);
assert.match(opf, /<dc:title>Reflowable &amp; Tested<\/dc:title>/);
assert.equal(/rendition:layout|pre-paginated/.test(opf), false, 'package remains reflowable');
assert.equal((opf.match(/<itemref\b/g) || []).length, 2, 'both chapters are in the spine');
assert.match(opf, /href="images\/image-1\.png" media-type="image\/png"/);
assert.match(files.get('OEBPS/nav.xhtml'), /chapter-1\.xhtml[\s\S]*chapter-2\.xhtml/);
assert.match(files.get('OEBPS/toc.ncx'), new RegExp(identifier));
assert.match(files.get('OEBPS/chapter-2.xhtml'), /<img src="images\/image-1\.png" alt="Test"\/>/);
assert.deepEqual(files.get('OEBPS/images/image-1.png'), imageBytes);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Unsafe', html: '<p>Unsafe</p>' }],
        assets: [{ id: 'image-1', fileName: '../escape.png', mediaType: 'image/png', bytes: imageBytes }]
    }),
    /Invalid EPUB image filename/
);
assert.throws(
    () => buildReflowablePublicationFiles({ identifier, chapters: [] }),
    /at least one chapter/
);

const supportedImageAssets = [
    { mediaType: 'image/png', fileName: 'asset.png' },
    { mediaType: 'image/jpeg', fileName: 'asset.jpg' },
    { mediaType: 'image/jpeg', fileName: 'asset.jpeg' },
    { mediaType: 'image/gif', fileName: 'asset.gif' },
    { mediaType: 'image/svg+xml', fileName: 'asset.svg' },
    { mediaType: 'image/webp', fileName: 'asset.webp' }
];
for (const asset of supportedImageAssets) {
    const typedFiles = buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Typed asset', html: '<p>Typed asset</p>' }],
        assets: [{ id: 'typed-asset', ...asset, bytes: imageBytes }]
    });
    assert.equal(
        typedFiles.has(`OEBPS/images/${asset.fileName}`),
        true,
        `${asset.mediaType} should retain its matching filename`
    );
    assert.ok(
        typedFiles.get('OEBPS/content.opf').includes(`media-type="${asset.mediaType}"`),
        `${asset.mediaType} should retain its exact manifest type`
    );
}

const mismatchedImageAssets = [
    { mediaType: 'image/png', fileName: 'asset.jpg' },
    { mediaType: 'image/jpeg', fileName: 'asset.png' },
    { mediaType: 'image/gif', fileName: 'asset.webp' },
    { mediaType: 'image/svg+xml', fileName: 'asset.gif' },
    { mediaType: 'image/webp', fileName: 'asset.svg' }
];
for (const asset of mismatchedImageAssets) {
    assert.throws(
        () => buildReflowablePublicationFiles({
            identifier,
            chapters: [{ title: 'Mismatch', html: '<p>Mismatch</p>' }],
            assets: [{ id: 'mismatch', ...asset, bytes: imageBytes }]
        }),
        /filename does not match its media type/,
        `${asset.mediaType} should reject ${asset.fileName}`
    );
}

assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Unsupported', html: '<p>Unsupported</p>' }],
        assets: [{
            id: 'unsupported',
            fileName: 'asset.bmp',
            mediaType: 'image/bmp',
            bytes: imageBytes
        }]
    }),
    /Unsupported EPUB image type/,
    'the package boundary should reject image types outside the extractor allowlist'
);
for (const fileName of ['png', '.png']) {
    assert.throws(
        () => buildReflowablePublicationFiles({
            identifier,
            chapters: [{ title: 'Missing filename', html: '<p>Missing filename</p>' }],
            assets: [{
                id: 'missing-filename',
                fileName,
                mediaType: 'image/png',
                bytes: imageBytes
            }]
        }),
        /filename does not match its media type/,
        `${fileName} should not pass without both a basename and extension separator`
    );
}

const packageFixture = (assets, chapters = [
    { title: 'Asset identity', html: '<p>Asset identity</p>' }
]) => ({ identifier, chapters, assets });

for (const id of [undefined, null, '']) {
    assert.throws(
        () => buildReflowablePublicationFiles(packageFixture([{
            id,
            fileName: 'missing-id.png',
            mediaType: 'image/png',
            bytes: imageBytes
        }])),
        /EPUB image id is required/,
        'every package asset should provide an explicit non-empty id'
    );
}

for (const bytes of [undefined, null, new Uint8Array(), new Uint16Array([1]), []]) {
    assert.throws(
        () => buildReflowablePublicationFiles(packageFixture([{
            id: 'missing-bytes',
            fileName: 'missing-bytes.png',
            mediaType: 'image/png',
            bytes
        }])),
        /non-empty byte payload/,
        'every package asset should provide typed, non-empty bytes'
    );
}

const arrayBufferFiles = buildReflowablePublicationFiles(packageFixture([{
    id: 'array-buffer',
    fileName: 'array-buffer.png',
    mediaType: 'image/png',
    bytes: imageBytes.buffer
}]));
assert.equal(
    arrayBufferFiles.get('OEBPS/images/array-buffer.png'),
    imageBytes.buffer,
    'a non-empty ArrayBuffer should remain a supported binary payload'
);

assert.throws(
    () => buildReflowablePublicationFiles(packageFixture([
        { id: 'duplicate', fileName: 'first.png', mediaType: 'image/png', bytes: imageBytes },
        { id: 'duplicate', fileName: 'second.png', mediaType: 'image/png', bytes: imageBytes }
    ])),
    /Duplicate EPUB package item id/,
    'image manifest ids should be unique'
);
assert.throws(
    () => buildReflowablePublicationFiles(packageFixture([
        { id: 'first', fileName: 'duplicate.png', mediaType: 'image/png', bytes: imageBytes },
        { id: 'second', fileName: 'duplicate.png', mediaType: 'image/png', bytes: imageBytes }
    ])),
    /Duplicate EPUB image filename/,
    'image archive filenames should be unique'
);

for (const id of ['bookid', 'nav', 'ncx', 'css', 'ch1', 'ch2']) {
    assert.throws(
        () => buildReflowablePublicationFiles(packageFixture([{
            id,
            fileName: `${id}.png`,
            mediaType: 'image/png',
            bytes: imageBytes
        }], [
            { title: 'First', html: '<p>First</p>' },
            { title: 'Second', html: '<p>Second</p>' }
        ])),
        /Duplicate EPUB package item id/,
        `${id} should remain reserved for package-owned metadata or manifest items`
    );
}

const packagedImageChapters = [
    { title: 'Present image', html: '<p><img src="images/image-1.png" alt="Present"/></p>' }
];
const packagedImageAssets = [
    { id: 'image-1', fileName: 'image-1.png', mediaType: 'image/png', bytes: imageBytes }
];
assert.doesNotThrow(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: packagedImageChapters,
        assets: packagedImageAssets
    }),
    'a chapter may reference a packaged images/* asset'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Missing image', html: '<p><img src="images/missing.png" alt="Missing"/></p>' }],
        assets: packagedImageAssets
    }),
    /unresolved/,
    'absent images/* references must fail at the package boundary'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Data URL', html: '<p><img src="data:image/png;base64,AAAA" alt="Inline"/></p>' }],
        assets: packagedImageAssets
    }),
    /packaged asset/,
    'data URLs must not remain in packaged chapter HTML'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Blob URL', html: '<p><img src="blob:https://alphaeusng.github.io/1" alt="Blob"/></p>' }],
        assets: packagedImageAssets
    }),
    /packaged asset/,
    'blob URLs must not remain in packaged chapter HTML'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Remote URL', html: '<p><img src="https://example.com/cover.png" alt="Remote"/></p>' }],
        assets: packagedImageAssets
    }),
    /remote image source must be embedded locally/,
    'remote image references must fail at the final package boundary'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Protocol-relative URL', html: '<p><img src="//example.com/cover.png" alt="Remote"/></p>' }],
        assets: packagedImageAssets
    }),
    /remote image source must be embedded locally/,
    'protocol-relative image references must fail at the final package boundary'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Encoded URL', html: '<p><img src="https&#58;//example.com/cover.png" alt="Remote"/></p>' }],
        assets: packagedImageAssets
    }),
    /remote image source must be embedded locally/,
    'numeric HTML entities must not hide a remote image scheme'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Named URL', html: '<p><img src="https&colon;&sol;&sol;example.com/cover.png" alt="Remote"/></p>' }],
        assets: packagedImageAssets
    }),
    /remote image source must be embedded locally/,
    'named HTML entities must not hide a remote image scheme'
);
for (const fixture of [
    {
        label: 'inline CSS background',
        html: '<p style="background-image:url(https://private.example.test/background.png?token=secret)">Remote background</p>'
    },
    {
        label: 'imported stylesheet',
        html: '<style>@import url(//private.example.test/book.css);</style><p>Remote styles</p>'
    },
    {
        label: 'SVG image',
        html: '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://private.example.test/panel.png?token=secret"/></svg>'
    }
]) {
    assert.throws(
        () => buildReflowablePublicationFiles({
            identifier,
            chapters: [{ title: 'Remote resource', html: fixture.html }],
            assets: packagedImageAssets
        }),
        (error) => (
            /(?:remote resource|stylesheet imports)/i.test(error.message)
            && !error.message.includes('private.example.test')
            && !error.message.includes('secret')
        ),
        `${fixture.label} references must fail without disclosing their URL`
    );
}
assert.doesNotThrow(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{
            title: 'Local and linked resources',
            html: '<style>.cover{background-image:url(images/image-1.png)}</style><p class="cover"><a href="https://example.com/notes">Notes</a></p>'
        }],
        assets: packagedImageAssets
    }),
    'declared local CSS images and ordinary reader hyperlinks remain supported'
);
for (const fixture of [
    ['audio', '<audio src="https://private.example.test/audio.mp3"></audio>'],
    ['video', '<video poster="https://private.example.test/poster.png"></video>'],
    ['responsive source', '<picture><source srcset="https://private.example.test/cover.webp"><img src="images/image-1.png"/></picture>'],
    ['frame', '<iframe src="https://private.example.test/frame"></iframe>'],
    ['object', '<object data="https://private.example.test/object.pdf"></object>'],
    ['embed', '<embed src="https://private.example.test/embed.pdf">'],
    ['script', '<script src="https://private.example.test/book.js"></script>'],
    ['event handler', '<p onload="fetch(\'https://private.example.test/event\')">Event</p>'],
    ['javascript link', '<a href="javascript:fetch(\'https://private.example.test/link\')">Unsafe</a>'],
    ['entity-hidden javascript link', '<a href="java&Tab;script&colon;alert(1)">Unsafe</a>'],
    ['form', '<form action="https://private.example.test/submit"><button>Send</button></form>'],
    ['stylesheet link', '<link rel="stylesheet" href="https://private.example.test/book.css">'],
    ['base URL', '<base href="https://private.example.test/">'],
    ['refresh metadata', '<meta http-equiv="refresh" content="0;url=https://private.example.test/next">']
]) {
    assert.throws(
        () => buildReflowablePublicationFiles({
            identifier,
            chapters: [{ title: 'Active content', html: fixture[1] }],
            assets: packagedImageAssets
        }),
        (error) => (
            error.name === 'ChapterResourceError'
            && /unsupported active content/i.test(error.message)
            && !error.message.includes('private.example.test')
        ),
        `${fixture[0]} elements must not survive into a chapter`
    );
}
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{
            title: 'Image source set',
            html: '<img src="images/image-1.png" srcset="https://private.example.test/large.png 2x">'
        }],
        assets: packagedImageAssets
    }),
    (error) => (
        error.name === 'ChapterResourceError'
        && /image source sets are unsupported/i.test(error.message)
        && !error.message.includes('private.example.test')
    ),
    'an image srcset must not bypass the validated src attribute'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{
            title: 'External SVG use',
            html: '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://private.example.test/icons.svg#one"/></svg>'
        }],
        assets: packagedImageAssets
    }),
    (error) => (
        error.name === 'ChapterResourceError'
        && /remote resource/i.test(error.message)
        && !error.message.includes('private.example.test')
    ),
    'an external SVG use must not bypass SVG image validation'
);
assert.doesNotThrow(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{
            title: 'Internal SVG use',
            html: '<svg xmlns="http://www.w3.org/2000/svg"><defs><path id="mark" d="M0 0h1v1z"/></defs><use href="#mark"/></svg>'
        }],
        assets: packagedImageAssets
    }),
    'an internal SVG fragment reference remains self-contained'
);
assert.throws(
    () => assertChapterMarkupCanRenderLocally('<img src="/same-origin-private.png">'),
    /external resource/,
    'preview validation must reject same-origin relative loads as well as remote schemes'
);
assert.doesNotThrow(
    () => assertChapterMarkupCanRenderLocally(
        '<p style="background-image:url(data:image/png;base64,AAAA)"><a href="https://example.com/notes">Notes</a></p>'
    ),
    'local data resources and intentional reader hyperlinks are inert enough to preview'
);
assert.doesNotThrow(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{
            title: 'Inert source text',
            html: '<!-- <iframe src="https://example.com/frame"></iframe> --><style>.label::after{content:"<script>"}</style><p>Safe</p>'
        }]
    }),
    'comments and CSS strings that name active tags must not cause false rejections'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{ title: 'Traversal', html: '<p><img src="images/../image-1.png" alt="Traversal"/></p>' }],
        assets: packagedImageAssets
    }),
    /unresolved/,
    'relative traversal must not satisfy a packaged image name'
);
assert.throws(
    () => buildReflowablePublicationFiles({
        identifier,
        chapters: [{
            title: 'Mixed',
            html: '<p><img src="images/image-1.png" alt="Ok"/><img src="images/missing.png" alt="Bad"/></p>'
        }],
        assets: packagedImageAssets
    }),
    /unresolved/,
    'one unresolved image fails the whole package even when another reference is valid'
);

const archive = await generateEpubArchive(JSZip, files, { type: 'nodebuffer' });
assert.equal(archive.readUInt32LE(0), 0x04034b50, 'archive starts with a local file header');
assert.equal(archive.readUInt16LE(8), 0, 'mimetype entry is stored without compression');
const firstNameLength = archive.readUInt16LE(26);
assert.equal(archive.subarray(30, 30 + firstNameLength).toString('utf8'), 'mimetype');
const firstExtraLength = archive.readUInt16LE(28);
const firstCompressedSize = archive.readUInt32LE(18);
const secondHeaderOffset = 30 + firstNameLength + firstExtraLength + firstCompressedSize;
assert.equal(archive.readUInt32LE(secondHeaderOffset), 0x04034b50);
assert.equal(archive.readUInt16LE(secondHeaderOffset + 8), 8, 'publication content uses DEFLATE');

const loaded = await JSZip.loadAsync(archive);
assert.deepEqual(
    Object.keys(loaded.files).filter((name) => !loaded.files[name].dir).sort(),
    [...files.keys()].sort(),
    'archive contains exactly the publication files'
);
assert.equal(await loaded.file('mimetype').async('string'), 'application/epub+zip');

const adapterArchive = await buildReflowableEpubArchive(JSZip, {
    title: 'Adapter image test',
    author: 'KoboForge',
    lang: 'en',
    identifier: 'urn:uuid:adapter-image-fixture',
    modified: '2026-08-09T00:00:00Z',
    chapters: [
        { title: 'Image', html: '<h1>Image</h1><img src="images/image-1.png" alt="One image"/>' }
    ],
    assets: [
        { id: 'image-1', fileName: 'image-1.png', mediaType: 'image/png', bytes: imageBytes }
    ]
}, { type: 'nodebuffer' });
const adapterLoaded = await JSZip.loadAsync(adapterArchive);
assert.deepEqual(
    Object.keys(adapterLoaded.files).filter((name) => name.startsWith('OEBPS/images/')),
    ['OEBPS/images/image-1.png'],
    'the combined archive adapter packages each prepared image exactly once'
);
assert.deepEqual(
    await adapterLoaded.file('OEBPS/images/image-1.png').async('uint8array'),
    imageBytes,
    'the combined archive adapter preserves prepared image bytes'
);
assert.match(
    await adapterLoaded.file('OEBPS/content.opf').async('string'),
    /href="images\/image-1\.png" media-type="image\/png"/,
    'the combined archive adapter manifests its image'
);
assert.match(
    await adapterLoaded.file('OEBPS/chapter-1.xhtml').async('string'),
    /src="images\/image-1\.png"/,
    'the combined archive adapter keeps the chapter image reference'
);

const exportStages = [];
const stagedArchive = await buildReflowableEpubArchive(JSZip, {
    title: 'Adapter image test',
    author: 'KoboForge',
    lang: 'en',
    identifier: 'urn:uuid:adapter-image-fixture',
    modified: '2026-08-09T00:00:00Z',
    chapters: [
        { title: 'Image', html: '<h1>Image</h1><img src="images/image-1.png" alt="One image"/>' }
    ],
    assets: [
        { id: 'image-1', fileName: 'image-1.png', mediaType: 'image/png', bytes: imageBytes }
    ]
}, {
    type: 'nodebuffer',
    onStage: (stage) => exportStages.push(stage)
});
assert.deepEqual(exportStages, ['package', 'zip'], 'archive adapter names package then ZIP');
const stagedLoaded = await JSZip.loadAsync(stagedArchive);
assert.deepEqual(
    await stagedLoaded.file('OEBPS/images/image-1.png').async('uint8array'),
    imageBytes,
    'named export stages must not change packaged image bytes'
);

const linkedChapters = [
    {
        title: 'First',
        html: `<h1 id="one">First</h1><a href="#one">Here</a><a href="#two">Next</a>
<p><a id="footnote-ref-1" href="#footnote-1">Note 1</a></p>`
    },
    {
        title: 'Second',
        html: `<h1 id="two">Second</h1><a href="#two">Here</a><a href="#one">Previous</a>
<p id="footnote-1">Note 1 <a href="#footnote-ref-1">Return</a></p>`
    }
];
function exportLinkedBook(chapters) {
    return buildReflowableEpubArchive(JSZip, {
        title: 'Fragment links', author: 'KoboForge', lang: 'en',
        identifier: 'urn:uuid:43c5a84c-54ef-4e54-8a18-a5f05cf02ce9',
        chapters
    }, { type: 'nodebuffer' });
}

const splitArchive = await exportLinkedBook(linkedChapters);
const splitZip = await JSZip.loadAsync(splitArchive);
for (const [index, localId] of ['one', 'two'].entries()) {
    const path = `OEBPS/chapter-${index + 1}.xhtml`;
    const markup = await splitZip.file(path).async('string');
    assert.ok(markup.includes(`href="#${localId}"`));
    const fragments = [...markup.matchAll(/\shref="([^"#]*)#([^"]+)"/g)];
    assert.equal(fragments.length, 3);
    for (const [, file, id] of fragments) {
        const targetPath = new URL(file, `https://book.invalid/${path}`).pathname.slice(1);
        const target = splitZip.file(targetPath);
        assert.ok(target, `Missing ${targetPath}`);
        assert.ok((await target.async('string')).includes(`id="${id}"`), `Missing ${targetPath}#${id}`);
    }
}

const combined = linkedChapters.map(({ html }) => html).join('\n');
const singleZip = await JSZip.loadAsync(await exportLinkedBook([{ title: 'All', html: combined }]));
assert.ok((await singleZip.file('OEBPS/chapter-1.xhtml').async('string')).includes(combined));

if (process.env.EPUBCHECK_JAR) {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'koboforge-reflowable-'));
    const outputPath = join(fixtureRoot, 'fixture.epub');
    try {
        for (const book of [archive, splitArchive]) {
            writeFileSync(outputPath, book);
            const result = spawnSync('java', ['-jar', process.env.EPUBCHECK_JAR, outputPath], {
                encoding: 'utf8'
            });
            assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        }
        console.log('Reflowable EPUB package passed EPUBCheck.');
    } finally {
        rmSync(fixtureRoot, { recursive: true, force: true });
    }
}

console.log('KoboForge reflowable EPUB package tests passed.');
