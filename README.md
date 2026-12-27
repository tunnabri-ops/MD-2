# MD-2

Documents in, LLM-ready Markdown out — completely offline, zero dependencies,
one folder. Point it at the files your RAG pipeline, agent, or notes app
actually receives and get clean Markdown plus structured JSON blocks, an
outline, word/token counts, and honest warnings about anything it could not
read.

Inspired by [opendatalab/MinerU](https://github.com/opendatalab/MinerU), the
viral document-extraction toolkit. MD-2 is an original, dependency-free take
on the same idea for everyday documents: no Python environment, no model
downloads, no API keys, no uploads.

## Supported formats

| Format | What you get |
| --- | --- |
| HTML | Headings, paragraphs, lists, tables, code blocks, quotes, links, images; scripts/styles stripped, `javascript:` links neutralised |
| Markdown / plain text | Normalised blocks; ALL-CAPS and underlined headings detected in text |
| CSV / TSV | Markdown table; delimiter sniffed (`,` `;` tab `\|`), quoted fields honoured |
| JSON / NDJSON | Arrays of objects become tables; nested objects become headings and fields |
| XML / RSS / Atom | Feeds become dated, linked entries; generic XML becomes a heading tree |
| DOCX | Heading styles, bold/italic runs, lists, tables (embedded images counted, not extracted) |
| XLSX | Every sheet as a heading + table; shared strings, sparse columns, booleans |
| PPTX | One heading per slide, bullets as lists |
| EPUB | Chapters in spine order under the book title |
| PDF | Born-digital text with headings guessed from font size — **no OCR** (see Limits) |

Format is detected from the file extension, then magic bytes (PDF/ZIP
containers are opened to tell DOCX from XLSX from EPUB), then content.

## Quick start

Requires Node.js 18+. Nothing to install.

```bash
git clone https://github.com/tunnabri-ops/MD-2.git
cd MD-2

node bin/md-2.js convert examples/article.html
node bin/md-2.js convert report.docx --out report.md
node bin/md-2.js convert data.xlsx --json          # blocks + metadata + warnings
node bin/md-2.js convert book.epub --chunks --max-tokens 800
node bin/md-2.js inspect paper.pdf                 # outline, counts, warnings only
node bin/md-2.js batch ./inbox --out ./converted   # a whole folder at once
node bin/md-2.js serve                             # web studio on 127.0.0.1:4173
node bin/md-2.js mcp                               # MCP stdio server for AI agents
```

## RAG chunks

`--chunks` splits the document along its heading structure into pieces that
fit an approximate token budget (default 800), each labelled with its heading
path, with a small overlap carried into the next chunk. Oversized paragraphs
are split on sentence boundaries (word boundaries if there are none), and
tables/lists are never torn apart unless a single block exceeds the budget.

## Library use

```js
const { convert } = require('./src/core');
const result = convert(bufferOrString, { filename: 'report.docx', chunks: 1 });
result.markdown;   // clean Markdown
result.blocks;     // [{ type: 'heading', level, text }, { type: 'table', header, rows }, …]
result.metadata;   // outline, words, approxTokens, tables, links, …
result.warnings;   // anything unread, stated plainly
result.chunks;     // [{ id, headingPath, text, approxTokens }]
```

## MCP server

`node bin/md-2.js mcp` speaks MCP over stdio with four tools:
`convert_text`, `convert_file`, `inspect_text`, and `list_formats` — so a
coding agent can turn a spec, spreadsheet, or slide deck into Markdown
without leaving the machine.

## Web studio

`node bin/md-2.js serve` opens a local studio (127.0.0.1 only): drop a
document or paste text, convert, inspect the counts and warnings, copy or
download the Markdown. Uploads are capped at 25 MB and never leave the
machine.

## Limits, stated plainly

- **PDF is text extraction, not layout analysis.** Born-digital PDFs work;
  scanned/image PDFs produce an explicit "no extractable text — run OCR
  first" warning instead of silent empty output. Multi-column reading order
  follows the PDF content stream and may interleave. There is no OCR, no
  formula recognition, and no table reconstruction from PDF geometry.
- **DOCX images** are counted in a warning, not extracted. Tracked changes,
  footnotes, and text boxes are not read.
- **XLSX formulas** show their last calculated value, as stored in the file;
  dates are not reformatted.
- **Token counts are approximations** (~4 characters per token), labelled
  `approxTokens` everywhere they appear.
- HTML conversion is structural, not a full readability engine: navigation
  and footers in a saved page will appear as blocks unless the page marks
  them up semantically.

## Tests

```bash
node --test   # 24 tests: every format, chunking, MCP, HTTP studio
```

Fixtures for DOCX/XLSX/PPTX/EPUB/PDF are generated in the test suite itself,
so the tests need no binary files and no network.

## Licence

MIT. See [LICENSE](LICENSE).
