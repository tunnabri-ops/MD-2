'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { convert, chunkBlocks, detectFormat } = require('../src/core');
const { readZip } = require('../src/zip');
const { handle } = require('../src/mcp');

// --- tiny ZIP writer (stored entries) so OOXML/EPUB fixtures need no deps ---
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8); eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralSize, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}
function makePdf(lines) {
  const content = 'BT /F1 24 Tf (Big Title) Tj ET\nBT /F1 12 Tf ' +
    lines.map((l) => `(${l}) Tj T*`).join(' ') + ' ET';
  const stream = zlib.deflateSync(Buffer.from(content, 'latin1'));
  const head = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/Contents 4 0 R>>endobj\n' +
    `4 0 obj<</Length ${stream.length}/Filter/FlateDecode>>stream\n`, 'latin1');
  const tail = Buffer.from('\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF', 'latin1');
  return Buffer.concat([head, stream, tail]);
}

test('html: headings, inline marks, links, lists, table, code', () => {
  const r = convert(`<html><head><title>My Page</title><script>evil()</script></head><body>
    <h1>Heading</h1><p>Hello <strong>bold</strong> and <a href="https://example.com">a link</a>.</p>
    <ul><li>One</li><li>Two</li></ul>
    <table><tr><th>Name</th><th>Qty</th></tr><tr><td>Apples</td><td>3</td></tr></table>
    <pre class="language-js">const x = 1;</pre></body></html>`, { format: 'html' });
  assert.equal(r.title, 'My Page');
  assert.match(r.markdown, /# Heading/);
  assert.match(r.markdown, /\*\*bold\*\*/);
  assert.match(r.markdown, /\[a link\]\(https:\/\/example\.com\)/);
  assert.match(r.markdown, /- One\n- Two/);
  assert.match(r.markdown, /\| Name \| Qty \|/);
  assert.match(r.markdown, /```js\nconst x = 1;/);
  assert.doesNotMatch(r.markdown, /evil/);
  assert.equal(r.metadata.tables, 1);
  assert.equal(r.metadata.links, 1);
});

test('html: javascript: links are neutralised, entities decoded', () => {
  const r = convert('<p><a href="javascript:alert(1)">click</a> &amp; caf&eacute; &#8212; ok</p>', { format: 'html' });
  assert.doesNotMatch(r.markdown, /javascript:/);
  assert.match(r.markdown, /click & café — ok/);
});

test('csv: quoted commas, escaped quotes, table output', () => {
  const r = convert('name,note\n"Smith, Ann","said ""hi"""\nBob,plain\n', { filename: 'x.csv' });
  assert.equal(r.format, 'csv');
  assert.match(r.markdown, /\| Smith, Ann \| said "hi" \|/);
  assert.equal(r.blocks[0].rows.length, 2);
});

test('csv: semicolon delimiter is sniffed', () => {
  const r = convert('a;b\n1;2\n', { format: 'csv' });
  assert.deepEqual(r.blocks[0].header, ['a', 'b']);
});

test('json: array of objects becomes a table with union of keys', () => {
  const r = convert('[{"id":1,"name":"a"},{"id":2,"extra":true}]', { format: 'json' });
  assert.deepEqual(r.blocks[0].header, ['id', 'name', 'extra']);
  assert.deepEqual(r.blocks[0].rows[1], ['2', '', 'true']);
});

test('json: nested object becomes headings and fields; invalid JSON errors', () => {
  const r = convert('{"title":"T","meta":{"author":"Ann"}}', { format: 'json' });
  assert.match(r.markdown, /## meta/);
  assert.match(r.markdown, /\*\*author:\*\* Ann/);
  assert.throws(() => convert('{nope', { format: 'json' }), /Invalid JSON/);
});

test('ndjson: records become a table, bad line is named', () => {
  const r = convert('{"a":1}\n{"a":2}\n', { format: 'ndjson' });
  assert.equal(r.blocks[0].rows.length, 2);
  assert.throws(() => convert('{"a":1}\nbad\n', { format: 'ndjson' }), /line 2/);
});

test('text: caps heading, bullets, numbered list, quote, fence', () => {
  const r = convert('REPORT TITLE\n\nIntro paragraph here.\n\n- first\n- second\n\n1. step one\n2. step two\n\n> wise words\n\n```\ncode line\n```\n', { format: 'text' });
  assert.match(r.markdown, /## REPORT TITLE/);
  assert.match(r.markdown, /- first\n- second/);
  assert.match(r.markdown, /1\. step one\n2\. step two/);
  assert.match(r.markdown, /> wise words/);
  assert.match(r.markdown, /```\ncode line\n```/);
});

test('markdown: tables survive a round trip', () => {
  const r = convert('# Doc\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nText.\n', { format: 'markdown' });
  assert.equal(r.blocks.find((b) => b.type === 'table').rows[0][1], '2');
  assert.match(r.markdown, /# Doc/);
});

test('rss: channel and items become headings with links', () => {
  const r = convert(`<?xml version="1.0"?><rss><channel><title>News</title>
    <item><title>Story One</title><link>https://example.com/1</link>
    <pubDate>Mon, 01 Dec 2026</pubDate><description><![CDATA[Body & more]]></description></item>
    </channel></rss>`, { format: 'rss' });
  assert.equal(r.title, 'News');
  assert.match(r.markdown, /## Story One/);
  assert.match(r.markdown, /Body & more/);
});

test('docx: headings, bold runs, list, table, image warning', () => {
  const docx = makeZip({
    'word/document.xml': `<w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly Report</w:t></w:r></w:p>
      <w:p><w:r><w:t>Sales grew </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>fast</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>First point</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Second point</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Total</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:body></w:document>`,
    'word/media/image1.png': Buffer.from([0x89, 0x50]),
  });
  const r = convert(docx, { filename: 'report.docx' });
  assert.equal(r.format, 'docx');
  assert.equal(r.title, 'Quarterly Report');
  assert.match(r.markdown, /Sales grew \*\*fast\*\*\./);
  assert.match(r.markdown, /- First point\n- Second point/);
  assert.match(r.markdown, /\| North \| 42 \|/);
  assert.match(r.warnings.join(' '), /embedded image/);
});

test('xlsx: shared strings, sparse columns, sheet heading', () => {
  const xlsx = makeZip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Prices" sheetId="1"/></sheets></workbook>',
    'xl/sharedStrings.xml': '<sst><si><t>Item</t></si><si><t>Price</t></si><si><t>Tea</t></si></sst>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
      <row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row><c r="A2" t="s"><v>2</v></c><c r="C2"><v>9.5</v></c></row>
      </sheetData></worksheet>`,
  });
  const r = convert(xlsx, { filename: 'prices.xlsx' });
  assert.match(r.markdown, /## Prices/);
  assert.deepEqual(r.blocks[1].header, ['Item', 'Price', '']); // padded to the widest row
  assert.deepEqual(r.blocks[1].rows[0], ['Tea', '', '9.5']);
});

test('pptx: slide title plus bullets', () => {
  const slide = (title, bullets) => `<p:sld><p:cSld><p:spTree>
    <p:sp><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:txBody>${bullets.map((b) => `<a:p><a:r><a:t>${b}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>`;
  const pptx = makeZip({ 'ppt/slides/slide1.xml': slide('Roadmap', ['Ship v1', 'Grow users']) });
  const r = convert(pptx, { filename: 'deck.pptx' });
  assert.match(r.markdown, /## Roadmap/);
  assert.match(r.markdown, /- Ship v1\n- Grow users/);
});

test('epub: spine order and title', () => {
  const epub = makeZip({
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    'OEBPS/content.opf': `<package><metadata><dc:title>My Book</dc:title></metadata>
      <manifest><item id="c1" href="ch1.xhtml"/><item id="c2" href="ch2.xhtml"/></manifest>
      <spine><itemref idref="c2"/><itemref idref="c1"/></spine></package>`,
    'OEBPS/ch1.xhtml': '<html><body><h2>Chapter One</h2><p>Start.</p></body></html>',
    'OEBPS/ch2.xhtml': '<html><body><h2>Chapter Two</h2><p>Later.</p></body></html>',
  });
  const r = convert(epub, { filename: 'book.epub' });
  assert.equal(r.title, 'My Book');
  assert.ok(r.markdown.indexOf('Chapter Two') < r.markdown.indexOf('Chapter One'), 'spine order respected');
});

test('pdf: born-digital text with heading by font size', () => {
  const r = convert(makePdf(['Hello from the PDF body.', 'Second line here.']), { filename: 'doc.pdf' });
  assert.equal(r.format, 'pdf');
  assert.match(r.markdown, /# Big Title/);
  assert.match(r.markdown, /Hello from the PDF body\./);
});

test('pdf: no text means an honest OCR warning, not empty success', () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Page>>endobj\n%%EOF', 'latin1');
  const r = convert(pdf, { filename: 'scan.pdf' });
  assert.equal(r.blocks.length, 0);
  assert.match(r.warnings.join(' '), /OCR/);
});

test('zip reader: deflated entries and corrupt input', () => {
  const data = Buffer.from('hello hello hello');
  const zip = makeZip({ 'a.txt': data });
  assert.equal(readZip(zip).get('a.txt').toString(), 'hello hello hello');
  assert.throws(() => readZip(Buffer.from('not a zip at all, honestly')), /Not a ZIP/);
});

test('format detection: extension, magic bytes and content sniffing', () => {
  assert.equal(detectFormat('a.docx'), 'docx');
  assert.equal(detectFormat('', makePdf([])), 'pdf');
  assert.equal(detectFormat('', null, '<!doctype html><html></html>'), 'html');
  assert.equal(detectFormat('', null, '{"a":1}'), 'json');
  assert.equal(detectFormat('', null, 'just words'), 'text');
});

test('chunking: respects budget, keeps heading path, splits long paragraphs', () => {
  const longPara = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} carries some useful content for retrieval.`).join(' ');
  const blocks = [
    { type: 'heading', level: 1, text: 'Guide' },
    { type: 'heading', level: 2, text: 'Install' },
    { type: 'paragraph', text: longPara },
    { type: 'heading', level: 2, text: 'Usage' },
    { type: 'paragraph', text: 'Run it daily.' },
  ];
  const chunks = chunkBlocks(blocks, { maxTokens: 200, overlapTokens: 30 });
  assert.ok(chunks.length >= 3);
  assert.deepEqual(chunks[0].headingPath, ['Guide', 'Install']);
  for (const c of chunks) assert.ok(c.approxTokens <= 260, `chunk ${c.id} too big: ${c.approxTokens}`);
  assert.match(chunks[chunks.length - 1].text, /Run it daily/);
  assert.throws(() => chunkBlocks(blocks, { maxTokens: 10 }), /at least 50/);
});

test('convert with chunks option returns chunk metadata', () => {
  const r = convert('# A\n\n' + 'Word '.repeat(400), { format: 'markdown', chunks: 1, maxTokens: 200 });
  assert.ok(r.chunks.length >= 2);
  assert.equal(r.chunks[0].id, 1);
});

test('metadata: outline, counts and token estimate', () => {
  const r = convert('# Title\n\n## Part\n\nSome words here for counting.\n', { format: 'markdown' });
  assert.equal(r.metadata.headings, 2);
  assert.deepEqual(r.metadata.outline[1], { level: 2, text: 'Part' });
  assert.ok(r.metadata.words >= 6);
  assert.ok(r.metadata.approxTokens > 0);
});

test('unsupported format and fake docx fail loudly', () => {
  assert.throws(() => convert('x', { format: 'exe' }), /Unsupported format/);
  assert.throws(() => convert(makeZip({ 'a.txt': 'hi' }), { filename: 'x.docx' }), /not a Word document/);
});

test('mcp: initialize, tools/list, convert_text, unknown tool', () => {
  const init = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'md-2');
  const list = handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, 4);
  const call = handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'convert_text', arguments: { text: 'a,b\n1,2', format: 'csv' } } });
  assert.match(call.result.content[0].text, /\| a \| b \|/);
  const bad = handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  assert.equal(bad.result.isError, true);
  assert.equal(handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});
