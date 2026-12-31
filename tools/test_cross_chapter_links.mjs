import assert from 'node:assert/strict';
import { rewriteCrossChapterFragmentLinks as rewrite } from '../js/epub-package.js';

function chapters(...parts) {
    return parts.map((html, index) => ({ fileName: `chapter-${index + 1}.xhtml`, html }));
}

const first = `<h1 id="one">One</h1><a href="#one">Here</a><a href = '#two'>Next</a>
<a id="footnote-ref-1" href="#footnote-1">1</a>`;
const second = `<h1 id='two'>Two</h1><a href=#one>Back</a><a href="#two">Here</a>`;
const last = '<li id=footnote-1><a href="#footnote-ref-1">Return</a></li>';
assert.deepEqual(rewrite([]), []);
assert.deepEqual(rewrite(chapters(first)), [first]);
assert.deepEqual(rewrite(chapters(first, second, last)), [
    first.replace('#two', 'chapter-2.xhtml#two').replace('#footnote-1', 'chapter-3.xhtml#footnote-1'),
    second.replace('#one', 'chapter-1.xhtml#one'),
    last.replace('#footnote-ref-1', 'chapter-1.xhtml#footnote-ref-1')
]);

const unchanged = `<a href="#missing">Unknown</a><a href="#">Empty</a>
<a href="https://example.com/#x">Web</a><a href="mailto:a@example.com">Mail</a>
<a href="file.xhtml#x">File</a><a data-href="#x" title='> href="#x"'> href="#x"</a>
<!-- <a href="#x"> -->`;
const ids = `<p data-id="missing" id="x" title=' id="missing"'></p>`;
assert.deepEqual(rewrite(chapters(unchanged, ids)), [unchanged, ids]);

const encoded = `<a href="#a&amp;b"/><a href='#a%26b'/><a href="&#35;a&#38;b"/><a href="#bad%"/>`;
const targets = '<p id="a&amp;b"></p><p id="bad%"></p>';
assert.deepEqual(rewrite(chapters(encoded, targets, targets)), [
    `<a href="chapter-2.xhtml#a&amp;b"/><a href='chapter-2.xhtml#a%26b'/><a href="chapter-2.xhtml&#35;a&#38;b"/><a href="chapter-2.xhtml#bad%"/>`,
    targets, targets
]);
console.log('KoboForge cross-chapter fragment link tests passed.');
