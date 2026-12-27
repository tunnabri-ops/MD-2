'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { convert, FORMATS } = require('./core');

const HELP = `MD-2 — documents to LLM-ready Markdown / JSON, offline, zero dependencies.

Usage:
  md-2 convert <file> [--json] [--chunks] [--max-tokens N] [--out file]
  md-2 inspect <file>              Metadata, outline and warnings as JSON
  md-2 batch <dir> --out <dir>     Convert every supported file in a folder
  md-2 formats                     List supported input formats
  md-2 serve [--port 4173]         Local web studio on 127.0.0.1
  md-2 mcp                         MCP stdio server for AI agents
  md-2 --help

Formats: ${FORMATS.join(', ')} (detected from extension or content).
PDF support is born-digital text only — no OCR for scanned pages.`;

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function readInput(file) {
  if (!file) throw new Error('Missing file argument.');
  return fs.readFileSync(file);
}

async function main(argv = process.argv.slice(2)) {
  const [command, ...args] = argv;
  switch (command) {
    case undefined:
    case '--help':
    case '-h':
    case 'help':
      console.log(HELP);
      return;
    case 'formats':
      console.log(FORMATS.join('\n'));
      return;
    case 'convert': {
      const file = args.find((a) => !a.startsWith('--') && a !== flag(args, '--out') && a !== flag(args, '--max-tokens'));
      const result = convert(readInput(file), {
        filename: path.basename(file),
        chunks: args.includes('--chunks') ? 1 : 0,
        maxTokens: Number(flag(args, '--max-tokens') || 800),
      });
      for (const w of result.warnings) console.error(`warning: ${w}`);
      const output = args.includes('--json')
        ? JSON.stringify(result, null, 2) + '\n'
        : result.chunks
          ? result.chunks.map((c) => `<!-- chunk ${c.id} · ${c.headingPath.filter(Boolean).join(' > ') || '(no heading)'} · ~${c.approxTokens} tokens -->\n\n${c.text}`).join('\n\n') + '\n'
          : result.markdown;
      const out = flag(args, '--out');
      if (out) { fs.writeFileSync(out, output); console.error(`Wrote ${out} (${result.metadata.words} words, ~${result.metadata.approxTokens} tokens).`); }
      else process.stdout.write(output);
      return;
    }
    case 'inspect': {
      const file = args[0];
      const result = convert(readInput(file), { filename: path.basename(file) });
      console.log(JSON.stringify({
        format: result.format, title: result.title, metadata: result.metadata, warnings: result.warnings,
      }, null, 2));
      return;
    }
    case 'batch': {
      const dir = args.find((a) => !a.startsWith('--') && a !== flag(args, '--out'));
      const outDir = flag(args, '--out');
      if (!dir || !outDir) throw new Error('Usage: md-2 batch <dir> --out <dir>');
      fs.mkdirSync(outDir, { recursive: true });
      const exts = new Set(['.html', '.htm', '.md', '.txt', '.csv', '.tsv', '.json', '.ndjson', '.xml', '.rss', '.docx', '.xlsx', '.pptx', '.epub', '.pdf']);
      let done = 0, failed = 0;
      for (const name of fs.readdirSync(dir).sort()) {
        if (!exts.has(path.extname(name).toLowerCase())) continue;
        try {
          const result = convert(fs.readFileSync(path.join(dir, name)), { filename: name });
          fs.writeFileSync(path.join(outDir, name.replace(/\.[^.]+$/, '') + '.md'), result.markdown);
          console.log(`ok   ${name} -> ${result.metadata.words} words`);
          done++;
        } catch (e) {
          console.error(`fail ${name}: ${e.message}`);
          failed++;
        }
      }
      console.log(`Converted ${done} file(s), ${failed} failed.`);
      if (failed) process.exitCode = 1;
      return;
    }
    case 'serve': {
      const { startServer } = require('./server');
      const port = Number(flag(args, '--port') || 4173);
      const server = await startServer(port);
      console.log(`MD-2 studio: http://127.0.0.1:${server.address().port}/`);
      return;
    }
    case 'mcp': {
      require('./mcp').runMcp();
      return;
    }
    default:
      console.error(`Unknown command "${command}".\n\n${HELP}`);
      process.exitCode = 2;
  }
}

if (require.main === module) {
  main().catch((e) => { console.error(`error: ${e.message}`); process.exitCode = 1; });
}
module.exports = { main, HELP };
