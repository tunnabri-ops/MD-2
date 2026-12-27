'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { convert, FORMATS } = require('./core');

const MAX_BODY = 25 * 1024 * 1024; // 25 MB upload cap, stated in the studio UI.

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function createServer() {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(indexHtml);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true, name: 'MD-2', formats: FORMATS });
    if (req.method === 'GET' && url.pathname === '/api/formats') return sendJson(res, 200, { formats: FORMATS });
    if (req.method === 'POST' && url.pathname === '/api/convert') {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) { sendJson(res, 413, { error: 'Upload too large (25 MB limit).' }); req.destroy(); }
        else chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const input = body.contentBase64
            ? Buffer.from(body.contentBase64, 'base64')
            : String(body.text ?? '');
          if (!input.length) return sendJson(res, 400, { error: 'Provide "text" or "contentBase64".' });
          const result = convert(input, {
            filename: body.filename || '',
            format: body.format || null,
            chunks: body.chunks ? 1 : 0,
            maxTokens: Number(body.maxTokens || 800),
          });
          sendJson(res, 200, result);
        } catch (e) {
          sendJson(res, 400, { error: e.message });
        }
      });
      return;
    }
    sendJson(res, 404, { error: 'Not found.' });
  });
}

function startServer(port = 4173) {
  const server = createServer();
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

module.exports = { createServer, startServer };
