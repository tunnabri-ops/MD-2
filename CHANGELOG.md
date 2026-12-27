# Changelog

## 1.0.0 — 2026-12-27

- First release. Offline document-to-Markdown conversion with zero
  dependencies: HTML, Markdown, plain text, CSV/TSV, JSON/NDJSON, XML/RSS/
  Atom, DOCX, XLSX, PPTX, EPUB, and born-digital PDF text.
- Structured block output, outline/metadata, honest warnings (including the
  no-OCR warning for scanned PDFs), heading-aware RAG chunking with overlap.
- CLI (`convert`, `inspect`, `batch`, `formats`, `serve`, `mcp`), local web
  studio on 127.0.0.1, and an MCP stdio server with four tools.
- 24 automated tests; OOXML/EPUB/PDF fixtures are generated in-suite.
