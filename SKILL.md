---
name: md-2
description: Convert documents (HTML, CSV, JSON, XML/RSS, DOCX, XLSX, PPTX, EPUB, born-digital PDF) to LLM-ready Markdown, structured JSON blocks, or RAG chunks, fully offline. Use when an agent needs to read a spec, spreadsheet, slide deck, e-book, or saved web page as clean text.
---

# MD-2

Zero-dependency Node.js document converter. Requires Node 18+; nothing to
install.

## Commands

```bash
node bin/md-2.js convert <file>              # Markdown to stdout
node bin/md-2.js convert <file> --json       # blocks + metadata + warnings
node bin/md-2.js convert <file> --chunks --max-tokens 800
node bin/md-2.js inspect <file>              # outline, counts, warnings only
node bin/md-2.js batch <dir> --out <dir>     # convert a folder of documents
node bin/md-2.js serve                       # local web studio (127.0.0.1:4173)
node bin/md-2.js mcp                         # MCP stdio server (4 tools)
```

## Library

```js
const { convert } = require('./src/core');
const r = convert(buffer, { filename: 'report.docx', chunks: 1 });
// r.markdown, r.blocks, r.metadata, r.warnings, r.chunks
```

## Rules for agents

- Always check `warnings` before trusting the output. An empty PDF result
  with an OCR warning means the PDF is scanned images — MD-2 does no OCR;
  say so instead of reporting an empty document.
- Token counts are approximations (`approxTokens`, ~4 chars/token).
- DOCX embedded images are counted, not extracted; XLSX formulas show their
  stored calculated values.
- Everything runs locally; never upload the document anywhere to convert it.
