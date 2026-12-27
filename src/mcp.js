'use strict';
// Minimal MCP stdio server (JSON-RPC 2.0, newline-delimited).
const fs = require('node:fs');
const path = require('node:path');
const { convert, FORMATS } = require('./core');

const TOOLS = [
  {
    name: 'convert_text',
    description: 'Convert document text (HTML, Markdown, CSV, JSON, XML/RSS, plain text) to LLM-ready Markdown with metadata and warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        format: { type: 'string', description: `One of: ${FORMATS.join(', ')}. Omit to auto-detect.` },
        chunks: { type: 'boolean', description: 'Also return RAG chunks.' },
        maxTokens: { type: 'number', description: 'Approximate max tokens per chunk (default 800).' },
      },
      required: ['text'],
    },
  },
  {
    name: 'convert_file',
    description: 'Convert a local document file (HTML, CSV, JSON, DOCX, XLSX, PPTX, EPUB, PDF text, …) to Markdown. Reads only the path given.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        chunks: { type: 'boolean' },
        maxTokens: { type: 'number' },
      },
      required: ['path'],
    },
  },
  {
    name: 'inspect_text',
    description: 'Return metadata only (title, outline, word/token counts, warnings) for document text, without the full Markdown.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' }, format: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'list_formats',
    description: 'List the input formats MD-2 can convert, with honest limits.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function callTool(name, args = {}) {
  switch (name) {
    case 'convert_text':
      return convert(String(args.text ?? ''), { format: args.format || null, chunks: args.chunks ? 1 : 0, maxTokens: Number(args.maxTokens || 800) });
    case 'convert_file': {
      const file = String(args.path ?? '');
      return convert(fs.readFileSync(file), { filename: path.basename(file), chunks: args.chunks ? 1 : 0, maxTokens: Number(args.maxTokens || 800) });
    }
    case 'inspect_text': {
      const r = convert(String(args.text ?? ''), { format: args.format || null });
      return { format: r.format, title: r.title, metadata: r.metadata, warnings: r.warnings };
    }
    case 'list_formats':
      return { formats: FORMATS, limits: 'PDF is born-digital text only (no OCR). DOCX images are counted, not extracted. Token counts are approximations (~4 chars/token).' };
    default:
      throw new Error(`Unknown tool "${name}".`);
  }
}

function handle(message) {
  const { id, method, params } = message;
  if (id === undefined || id === null) return null; // notification
  try {
    let result;
    if (method === 'initialize') {
      result = {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'md-2', version: '1.0.0' },
      };
    } else if (method === 'ping') result = {};
    else if (method === 'tools/list') result = { tools: TOOLS };
    else if (method === 'tools/call') {
      const value = callTool(params.name, params.arguments || {});
      result = { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
    } else {
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
    return { jsonrpc: '2.0', id, result };
  } catch (e) {
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true } };
  }
}

function runMcp(input = process.stdin, output = process.stdout) {
  let buffer = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      const response = handle(message);
      if (response) output.write(JSON.stringify(response) + '\n');
    }
  });
}

module.exports = { runMcp, handle, TOOLS };
