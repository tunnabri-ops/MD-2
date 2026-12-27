'use strict';
/**
 * MD-2 core: turn documents into LLM-ready Markdown / structured JSON.
 *
 * A document becomes a list of blocks:
 *   { type: 'heading', level, text }
 *   { type: 'paragraph' | 'quote', text }        (text may carry inline Markdown)
 *   { type: 'list', ordered, items: [text] }
 *   { type: 'table', header: [text], rows: [[text]] }
 *   { type: 'code', language, text }
 *   { type: 'image', alt, src }
 *   { type: 'rule' }
 *
 * Supported inputs: HTML, Markdown, plain text, CSV/TSV, JSON, NDJSON,
 * XML / RSS / Atom, DOCX, XLSX, PPTX, EPUB and born-digital PDF text.
 * Zero dependencies; everything runs offline on Node's standard library.
 */
const zlib = require('node:zlib');
const { readZip } = require('./zip');

const FORMATS = ['html', 'markdown', 'text', 'csv', 'tsv', 'json', 'ndjson', 'xml', 'rss', 'docx', 'xlsx', 'pptx', 'epub', 'pdf'];

// ---------------------------------------------------------------- utilities
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', deg: '°', middot: '·', bull: '•' };
const LATIN = { agrave:'à',aacute:'á',acirc:'â',atilde:'ã',auml:'ä',aring:'å',aelig:'æ',ccedil:'ç',egrave:'è',eacute:'é',ecirc:'ê',euml:'ë',igrave:'ì',iacute:'í',icirc:'î',iuml:'ï',ntilde:'ñ',ograve:'ò',oacute:'ó',ocirc:'ô',otilde:'õ',ouml:'ö',oslash:'ø',ugrave:'ù',uacute:'ú',ucirc:'û',uuml:'ü',yacute:'ý',yuml:'ÿ',szlig:'ß',Agrave:'À',Aacute:'Á',Acirc:'Â',Atilde:'Ã',Auml:'Ä',Aring:'Å',AElig:'Æ',Ccedil:'Ç',Egrave:'È',Eacute:'É',Ecirc:'Ê',Euml:'Ë',Igrave:'Ì',Iacute:'Í',Icirc:'Î',Iuml:'Ï',Ntilde:'Ñ',Ograve:'Ò',Oacute:'Ó',Ocirc:'Ô',Otilde:'Õ',Ouml:'Ö',Oslash:'Ø',Ugrave:'Ù',Uacute:'Ú',Ucirc:'Û',Uuml:'Ü',Yacute:'Ý',pound:'£',euro:'€',yen:'¥',cent:'¢',sect:'§',para:'¶',times:'×',divide:'÷',plusmn:'±',frac12:'½',sup2:'²',sup3:'³',micro:'µ',iexcl:'¡',iquest:'¿' };
Object.assign(ENTITIES, LATIN);
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => (name in ENTITIES ? ENTITIES[name] : m));
}
function safeCodePoint(n) {
  try { return String.fromCodePoint(n); } catch { return ''; }
}
function cleanText(s) {
  return decodeEntities(String(s)).replace(/[ \t\r\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();
}
function stripTags(s) {
  return cleanText(String(s).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
}
function escapeCell(s) {
  return String(s).replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
}
function countWords(s) {
  const m = String(s).match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu);
  return m ? m.length : 0;
}
function approxTokens(s) {
  // Rough English/code average; stated as an estimate wherever it is shown.
  return Math.max(0, Math.ceil(String(s).length / 4));
}

// Inline HTML -> inline Markdown (links, emphasis, code, images).
function inlineHtml(html) {
  let s = String(html);
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const alt = attr(tag, 'alt') || '';
    const src = attr(tag, 'src') || '';
    return src ? `![${alt}](${src})` : alt;
  });
  s = s.replace(/<a\b[^>]*href\s*=\s*("[^"]*"|'[^']*')[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
    const url = href.slice(1, -1).trim();
    const text = stripTags(inner);
    if (!text) return '';
    if (!url || url.startsWith('#') || /^javascript:/i.test(url)) return text;
    return `[${text}](${url})`;
  });
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => `**${stripTags(inner)}**`);
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => `*${stripTags(inner)}*`);
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => `\`${stripTags(inner)}\``);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  return cleanText(s.replace(/<[^>]+>/g, ''));
}
function attr(tag, name) {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? decodeEntities(m[2] ?? m[3] ?? '') : null;
}

// ---------------------------------------------------------------- HTML
function parseHtml(html, warnings = []) {
  let s = String(html);
  let title = null;
  const titleMatch = s.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) title = stripTags(titleMatch[1]) || null;
  s = s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|form|button|select|textarea|input)\b[\s\S]*?(<\/\1\s*>|\/>)/gi, '')
    .replace(/<head\b[\s\S]*?<\/head>/gi, '');

  const blocks = [];
  const tokenRe = /<(h[1-6]|p|pre|blockquote|li|table|hr|img)\b([^>]*)>([\s\S]*?)<\/\1\s*>|<(hr|img)\b([^>]*)\/?>|<\/?(ul|ol)\b[^>]*>/gi;
  let listState = null; // { ordered, items }
  const flushList = () => {
    if (listState && listState.items.length) blocks.push({ type: 'list', ordered: listState.ordered, items: listState.items });
    listState = null;
  };
  let lastIndex = 0;
  const pushLooseText = (chunk) => {
    const text = inlineHtml(chunk);
    if (text) { flushList(); blocks.push({ type: 'paragraph', text }); }
  };
  let m;
  while ((m = tokenRe.exec(s)) !== null) {
    const between = s.slice(lastIndex, m.index);
    // Loose text only counts outside lists and when it is not pure markup.
    if (!listState && stripTags(between)) pushLooseText(between.replace(/<\/?(div|section|article|main|header|footer|nav|aside|span|figure|figcaption)\b[^>]*>/gi, '\n'));
    lastIndex = tokenRe.lastIndex;
    const tag = (m[1] || m[4] || m[6] || '').toLowerCase();
    const inner = m[3] ?? '';
    if (tag === 'ul' || tag === 'ol') {
      const closing = m[0].startsWith('</');
      if (closing) flushList();
      else { flushList(); listState = { ordered: tag === 'ol', items: [] }; }
    } else if (tag === 'li') {
      if (!listState) listState = { ordered: false, items: [] };
      const text = inlineHtml(inner.replace(/<\/?(ul|ol)\b[^>]*>/gi, ' '));
      if (text) listState.items.push(text);
    } else if (/^h[1-6]$/.test(tag)) {
      flushList();
      const text = inlineHtml(inner);
      if (text) blocks.push({ type: 'heading', level: Number(tag[1]), text });
    } else if (tag === 'p') {
      flushList();
      const text = inlineHtml(inner);
      if (text) blocks.push({ type: 'paragraph', text });
    } else if (tag === 'pre') {
      flushList();
      const lang = (attr(m[0].slice(0, m[0].indexOf('>') + 1), 'class') || '').match(/language-([\w-]+)/);
      const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\n+$/, '');
      if (text.trim()) blocks.push({ type: 'code', language: lang ? lang[1] : '', text });
    } else if (tag === 'blockquote') {
      flushList();
      const text = inlineHtml(inner.replace(/<\/?p\b[^>]*>/gi, '\n'));
      if (text) blocks.push({ type: 'quote', text });
    } else if (tag === 'table') {
      flushList();
      const table = parseHtmlTable(inner);
      if (table) blocks.push(table);
    } else if (tag === 'hr') {
      flushList();
      blocks.push({ type: 'rule' });
    } else if (tag === 'img') {
      flushList();
      const whole = m[0];
      const src = attr(whole, 'src') || '';
      if (src) blocks.push({ type: 'image', alt: attr(whole, 'alt') || '', src });
    }
  }
  if (!listState && stripTags(s.slice(lastIndex))) pushLooseText(s.slice(lastIndex));
  flushList();
  if (!blocks.length) warnings.push('No readable blocks found in the HTML.');
  return { title, blocks };
}
function parseHtmlTable(inner) {
  const rows = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let r;
  while ((r = rowRe.exec(inner)) !== null) {
    const cells = [];
    const cellRe = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let c;
    while ((c = cellRe.exec(r[1])) !== null) cells.push(inlineHtml(c[2]));
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return null;
  const width = Math.max(...rows.map((row) => row.length));
  const norm = rows.map((row) => [...row, ...Array(width - row.length).fill('')]);
  return { type: 'table', header: norm[0], rows: norm.slice(1) };
}

// ---------------------------------------------------------------- CSV / TSV
function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const s = String(text).replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
    else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}
function sniffDelimiter(text) {
  const first = String(text).split(/\r?\n/).find((l) => l.trim()) || '';
  const counts = [',', '\t', ';', '|'].map((d) => [d, first.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}
function tableFromRows(rows) {
  if (!rows.length) return [];
  const width = Math.max(...rows.map((r) => r.length));
  const norm = rows.map((r) => r.map((c) => cleanText(c)).concat(Array(width - r.length).fill('')));
  return [{ type: 'table', header: norm[0], rows: norm.slice(1) }];
}

// ---------------------------------------------------------------- JSON
function jsonBlocks(value, depth = 0) {
  if (Array.isArray(value) && value.length && value.every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
    const keys = [...new Set(value.flatMap((v) => Object.keys(v)))];
    return [{
      type: 'table',
      header: keys,
      rows: value.map((v) => keys.map((k) => cellValue(v[k]))),
    }];
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && depth < 3) {
    const blocks = [];
    for (const [key, v] of Object.entries(value)) {
      if (v && typeof v === 'object') {
        blocks.push({ type: 'heading', level: Math.min(2 + depth, 6), text: key });
        blocks.push(...jsonBlocks(v, depth + 1));
      } else {
        blocks.push({ type: 'paragraph', text: `**${key}:** ${cellValue(v)}` });
      }
    }
    return blocks;
  }
  if (Array.isArray(value)) {
    return [{ type: 'list', ordered: false, items: value.map((v) => cellValue(v)) }];
  }
  return [{ type: 'paragraph', text: cellValue(value) }];
}
function cellValue(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// ---------------------------------------------------------------- text / markdown
function parseText(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [], list = null, code = null;
  const flushPara = () => { if (para.length) { blocks.push({ type: 'paragraph', text: cleanText(para.join(' ')) }); para = []; } };
  const flushList = () => { if (list && list.items.length) blocks.push(list); list = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (code !== null) {
      if (/^```/.test(trimmed)) { blocks.push({ type: 'code', language: code.language, text: code.lines.join('\n') }); code = null; }
      else code.lines.push(line);
      continue;
    }
    const fence = trimmed.match(/^```([\w-]*)/);
    if (fence) { flushPara(); flushList(); code = { language: fence[1], lines: [] }; continue; }
    if (!trimmed) { flushPara(); flushList(); continue; }
    const mdHeading = trimmed.match(/^(#{1,6})\s+(.+)/);
    if (mdHeading) { flushPara(); flushList(); blocks.push({ type: 'heading', level: mdHeading[1].length, text: cleanText(mdHeading[2]) }); continue; }
    if (/^(=+|-{3,})$/.test(trimmed) && para.length === 1) {
      blocks.push({ type: 'heading', level: trimmed[0] === '=' ? 1 : 2, text: cleanText(para[0]) });
      para = []; continue;
    }
    if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) { flushPara(); flushList(); blocks.push({ type: 'rule' }); continue; }
    const bullet = trimmed.match(/^[-*•]\s+(.+)/);
    const numbered = trimmed.match(/^\d+[.)]\s+(.+)/);
    if (bullet || numbered) {
      flushPara();
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) { flushList(); list = { type: 'list', ordered, items: [] }; }
      list.items.push(cleanText((bullet || numbered)[1]));
      continue;
    }
    if (/^>\s?/.test(trimmed)) { flushPara(); flushList(); blocks.push({ type: 'quote', text: cleanText(trimmed.replace(/^>\s?/, '')) }); continue; }
    // Standalone ALL-CAPS line reads as a heading in plain-text documents.
    if (trimmed.length >= 3 && trimmed.length <= 80 && trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed) && !para.length) {
      flushList();
      blocks.push({ type: 'heading', level: 2, text: cleanText(trimmed) });
      continue;
    }
    flushList();
    para.push(trimmed);
  }
  if (code !== null) blocks.push({ type: 'code', language: code.language, text: code.lines.join('\n') });
  flushPara(); flushList();
  return blocks;
}
function parseMarkdown(text) {
  // Markdown tables first, the rest through the text parser.
  const blocks = [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let buffer = [];
  const flush = () => { if (buffer.length) { blocks.push(...parseText(buffer.join('\n'))); buffer = []; } };
  for (let i = 0; i < lines.length; i++) {
    const isTableRow = /^\s*\|.*\|\s*$/.test(lines[i]);
    const isSeparator = i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-');
    if (isTableRow && isSeparator) {
      flush();
      const split = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => cleanText(c));
      const header = split(lines[i]);
      const rows = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(split(lines[i])); i++; }
      i--;
      blocks.push({ type: 'table', header, rows });
    } else buffer.push(lines[i]);
  }
  flush();
  return blocks;
}

// ---------------------------------------------------------------- XML / feeds
function xmlTag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? stripTags(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')) : null;
}
function parseFeed(xml) {
  const channelTitle = xmlTag(xml.split(/<item[\s>]/i)[0], 'title');
  const blocks = [];
  if (channelTitle) blocks.push({ type: 'heading', level: 1, text: channelTitle });
  const itemRe = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m, count = 0;
  while ((m = itemRe.exec(xml)) !== null) {
    count++;
    const item = m[2];
    const title = xmlTag(item, 'title') || `Item ${count}`;
    const link = xmlTag(item, 'link') || attr(item.match(/<link\b[^>]*>/i)?.[0] || '', 'href');
    const date = xmlTag(item, 'pubDate') || xmlTag(item, 'published') || xmlTag(item, 'updated');
    const body = xmlTag(item, 'description') || xmlTag(item, 'summary') || xmlTag(item, 'content');
    blocks.push({ type: 'heading', level: 2, text: title });
    const meta = [date, link ? `[${link}](${link})` : null].filter(Boolean).join(' · ');
    if (meta) blocks.push({ type: 'paragraph', text: meta });
    if (body) blocks.push({ type: 'paragraph', text: cleanText(body) });
  }
  return { title: channelTitle, blocks, count };
}
function parseXml(xml) {
  if (/<(rss|feed)\b/i.test(xml) || /<(item|entry)\b/i.test(xml)) {
    const feed = parseFeed(xml);
    if (feed.count) return feed;
  }
  // Generic XML: element tree as nested headings + leaf text.
  const blocks = [];
  const walk = (chunk, depth) => {
    const re = /<([A-Za-z_][\w:.-]*)((?:\s+[^>]*?)?)>([\s\S]*?)<\/\1>|<([A-Za-z_][\w:.-]*)((?:\s+[^>]*?)?)\/>/g;
    let m, any = false;
    while ((m = re.exec(chunk)) !== null) {
      any = true;
      const name = m[1] || m[4];
      const inner = m[3] ?? '';
      if (/<[A-Za-z_]/.test(inner) && depth < 4) {
        blocks.push({ type: 'heading', level: Math.min(2 + depth, 6), text: name });
        walk(inner, depth + 1);
      } else {
        const text = stripTags(inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
        if (text) blocks.push({ type: 'paragraph', text: `**${name}:** ${text}` });
      }
    }
    if (!any) {
      const text = stripTags(chunk);
      if (text) blocks.push({ type: 'paragraph', text });
    }
  };
  walk(xml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, ''), 0);
  return { title: null, blocks };
}

// ---------------------------------------------------------------- OOXML / EPUB
function xmlTextRuns(xml, tag) {
  // Concatenate <w:t>/<a:t> style text nodes, honouring breaks and tabs.
  let out = '';
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>|<[wa]:br\\s*/>|<[wa]:tab\\s*/>`, 'g');
  let m;
  while ((m = re.exec(xml)) !== null) {
    if (m[1] !== undefined) out += decodeEntities(m[1]);
    else out += m[0].includes('tab') ? '\t' : '\n';
  }
  return out;
}
function parseDocx(buffer, warnings) {
  const files = readZip(buffer);
  const doc = files.get('word/document.xml');
  if (!doc) throw new Error('DOCX without word/document.xml — not a Word document.');
  const xml = doc.toString('utf8');
  const blocks = [];
  let title = null;
  const core = files.get('docProps/core.xml');
  if (core) title = xmlTag(core.toString('utf8'), 'dc:title');
  // Walk top-level paragraphs and tables in document order.
  const tokenRe = /<w:tbl>([\s\S]*?)<\/w:tbl>|<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>|<w:p(?:\s[^>]*)?\/>/g;
  let m;
  let pendingList = null;
  const flushList = () => { if (pendingList?.items.length) blocks.push(pendingList); pendingList = null; };
  while ((m = tokenRe.exec(xml)) !== null) {
    if (m[1] !== undefined) {
      flushList();
      const rows = [];
      for (const rowMatch of m[1].matchAll(/<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [];
        for (const cellMatch of rowMatch[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)) {
          cells.push(cleanText(xmlTextRuns(cellMatch[1], 'w:t')));
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) blocks.push(...tableFromRows(rows));
      continue;
    }
    const p = m[2] ?? '';
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] || '';
    const isList = /<w:numPr[\s/>]/.test(p);
    // Runs with bold/italic become inline Markdown.
    let text = '';
    for (const run of p.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)) {
      const runText = xmlTextRuns(run[1], 'w:t');
      if (!runText) continue;
      const bold = /<w:b(?:\s|\/>)/.test(run[1]) && !/<w:b w:val="(?:false|0)"/.test(run[1]);
      const italic = /<w:i(?:\s|\/>)/.test(run[1]) && !/<w:i w:val="(?:false|0)"/.test(run[1]);
      text += bold && italic ? `***${runText}***` : bold ? `**${runText}**` : italic ? `*${runText}*` : runText;
    }
    if (!text) text = xmlTextRuns(p, 'w:t');
    text = cleanText(text);
    if (!text) { flushList(); continue; }
    const heading = style.match(/^Heading(\d)$/i) || style.match(/^Title$/i);
    if (heading) {
      flushList();
      const level = heading[1] ? Math.min(Number(heading[1]), 6) : 1;
      blocks.push({ type: 'heading', level, text: stripInline(text) });
      if (!title && level === 1) title = stripInline(text);
    } else if (isList || /^List/i.test(style)) {
      if (!pendingList) pendingList = { type: 'list', ordered: /number|decimal/i.test(style), items: [] };
      pendingList.items.push(text);
    } else if (/^Quote/i.test(style)) {
      flushList();
      blocks.push({ type: 'quote', text });
    } else {
      flushList();
      blocks.push({ type: 'paragraph', text });
    }
  }
  flushList();
  const images = [...files.keys()].filter((k) => k.startsWith('word/media/')).length;
  if (images) warnings.push(`${images} embedded image(s) in the DOCX were not extracted (text and tables only).`);
  return { title, blocks };
}
function stripInline(s) {
  return String(s).replace(/\*\*\*?([^*]+)\*\*\*?/g, '$1').replace(/\*([^*]+)\*/g, '$1');
}
function parseXlsx(buffer, warnings) {
  const files = readZip(buffer);
  const shared = [];
  const sharedXml = files.get('xl/sharedStrings.xml');
  if (sharedXml) {
    for (const si of sharedXml.toString('utf8').matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(cleanText(xmlTextRuns(si[1], 't')));
    }
  }
  const sheetNames = [];
  const workbook = files.get('xl/workbook.xml');
  if (workbook) {
    for (const s of workbook.toString('utf8').matchAll(/<sheet[^>]*name="([^"]+)"/g)) sheetNames.push(decodeEntities(s[1]));
  }
  const sheetFiles = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort();
  if (!sheetFiles.length) throw new Error('XLSX without worksheets — not a spreadsheet.');
  const blocks = [];
  sheetFiles.forEach((file, idx) => {
    const xml = files.get(file).toString('utf8');
    const rows = [];
    for (const rowMatch of xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cell of rowMatch[1].matchAll(/<c\s+([^>]*)>([\s\S]*?)<\/c>|<c\s+([^>]*)\/>/g)) {
        const attrs = cell[1] || cell[3] || '';
        const inner = cell[2] || '';
        const ref = attrs.match(/r="([A-Z]+)\d+"/)?.[1];
        const col = ref ? columnIndex(ref) : cells.length;
        while (cells.length < col) cells.push('');
        const type = attrs.match(/t="(\w+)"/)?.[1];
        let value = '';
        if (type === 's') value = shared[Number(inner.match(/<v>([^<]*)<\/v>/)?.[1])] ?? '';
        else if (type === 'inlineStr') value = cleanText(xmlTextRuns(inner, 't'));
        else if (type === 'b') value = inner.includes('<v>1</v>') ? 'TRUE' : 'FALSE';
        else value = inner.match(/<v>([^<]*)<\/v>/)?.[1] ?? '';
        cells[col] = cleanText(value);
      }
      if (cells.some((c) => c !== '')) rows.push(cells);
    }
    blocks.push({ type: 'heading', level: 2, text: sheetNames[idx] || `Sheet ${idx + 1}` });
    if (rows.length) blocks.push(...tableFromRows(rows));
    else warnings.push(`Sheet "${sheetNames[idx] || idx + 1}" is empty.`);
  });
  return { title: sheetNames[0] || null, blocks };
}
function columnIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function parsePptx(buffer) {
  const files = readZip(buffer);
  const slides = [...files.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));
  if (!slides.length) throw new Error('PPTX without slides — not a presentation.');
  const blocks = [];
  slides.forEach((file, idx) => {
    const xml = files.get(file).toString('utf8');
    const shapes = [];
    for (const sp of xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
      const paras = [];
      for (const p of sp[1].matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)) {
        const text = cleanText(xmlTextRuns(p[1], 'a:t'));
        if (text) paras.push(text);
      }
      if (paras.length) shapes.push(paras);
    }
    const title = shapes[0]?.[0] || `Slide ${idx + 1}`;
    blocks.push({ type: 'heading', level: 2, text: title });
    for (const paras of shapes) {
      const body = paras === shapes[0] ? paras.slice(1) : paras;
      if (body.length === 1) blocks.push({ type: 'paragraph', text: body[0] });
      else if (body.length > 1) blocks.push({ type: 'list', ordered: false, items: body });
    }
  });
  return { title: blocks[0]?.text || null, blocks };
}
function parseEpub(buffer, warnings) {
  const files = readZip(buffer);
  const container = files.get('META-INF/container.xml');
  if (!container) throw new Error('EPUB without META-INF/container.xml — not an e-book.');
  const opfPath = container.toString('utf8').match(/full-path="([^"]+)"/)?.[1];
  const opf = opfPath && files.get(opfPath);
  if (!opf) throw new Error('EPUB package document (OPF) not found.');
  const opfXml = opf.toString('utf8');
  const title = xmlTag(opfXml, 'dc:title');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const manifest = new Map();
  for (const item of opfXml.matchAll(/<item\s+([^>]*)\/>/g)) {
    const id = item[1].match(/id="([^"]+)"/)?.[1];
    const href = item[1].match(/href="([^"]+)"/)?.[1];
    if (id && href) manifest.set(id, decodeURIComponent(href));
  }
  const spine = [...opfXml.matchAll(/<itemref\s+[^>]*idref="([^"]+)"/g)].map((m) => m[1]);
  const blocks = [];
  if (title) blocks.push({ type: 'heading', level: 1, text: title });
  let chapters = 0;
  for (const id of spine) {
    const href = manifest.get(id);
    const file = href && (files.get(base + href) || files.get(href));
    if (!file) { warnings.push(`EPUB spine item "${id}" could not be read and was skipped.`); continue; }
    chapters++;
    blocks.push(...parseHtml(file.toString('utf8')).blocks);
  }
  if (!chapters) warnings.push('No readable chapters found in the EPUB spine.');
  return { title, blocks };
}

// ---------------------------------------------------------------- PDF (born-digital text)
function parsePdf(buffer, warnings) {
  const raw = buffer.toString('latin1');
  if (!raw.startsWith('%PDF')) throw new Error('Not a PDF file (missing %PDF header).');
  const pageCount = (raw.match(/\/Type\s*\/Page[^s]/g) || []).length;
  const title = raw.match(/\/Title\s*\(([^)]*)\)/)?.[1] || null;
  const blocks = [];
  let current = [];
  let fontSize = 0;
  const flush = (asHeading) => {
    const text = cleanText(current.join(' '));
    current = [];
    if (!text) return;
    if (asHeading && text.length <= 120) blocks.push({ type: 'heading', level: fontSize >= 20 ? 1 : 2, text });
    else blocks.push({ type: 'paragraph', text });
  };
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m, textStreams = 0;
  while ((m = streamRe.exec(raw)) !== null) {
    let content = m[1];
    const dictStart = raw.lastIndexOf('<<', m.index);
    const dict = dictStart >= 0 ? raw.slice(dictStart, m.index) : '';
    if (/FlateDecode/.test(dict)) {
      try { content = zlib.inflateSync(Buffer.from(content, 'latin1')).toString('latin1'); }
      catch { continue; }
    }
    if (!/(Tj|TJ|BT)/.test(content)) continue;
    textStreams++;
    // Tokenise text-showing operators in order.
    const opRe = /\/[\w-]+\s+([\d.]+)\s+Tf|\((?:\\.|[^\\()])*\)\s*(?:Tj|'|")|\[(?:[^\]])*\]\s*TJ|<([0-9A-Fa-f\s]+)>\s*Tj|\b(Td|TD|T\*|ET)\b/g;
    let op;
    while ((op = opRe.exec(content)) !== null) {
      if (op[1] !== undefined) {
        const size = Number(op[1]);
        if (size >= 15 && fontSize < 15) flush(false);
        if (size < 15 && fontSize >= 15) flush(true);
        fontSize = size;
      } else if (op[3]) {
        if (current.join(' ').length > 0) flush(fontSize >= 15);
      } else if (op[2] !== undefined) {
        const hex = op[2].replace(/\s/g, '');
        let text = '';
        for (let i = 0; i + 1 < hex.length; i += 2) text += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
        if (text.trim()) current.push(text);
      } else {
        const strings = [...op[0].matchAll(/\((?:\\.|[^\\()])*\)/g)].map((s) => pdfLiteral(s[0].slice(1, -1)));
        const text = strings.join('');
        if (text.trim()) current.push(text);
      }
    }
    flush(fontSize >= 15);
    fontSize = 0;
  }
  if (!blocks.length) {
    warnings.push('No extractable text found. This PDF is likely scanned images — MD-2 does no OCR, so run it through an OCR tool first.');
  } else if (pageCount > 1) {
    warnings.push(`Extracted text from ${textStreams} content stream(s) across ~${pageCount} page(s); reading order follows the PDF content stream, so multi-column layouts may interleave.`);
  }
  return { title: title ? cleanText(title) : null, blocks };
}
function pdfLiteral(s) {
  return s.replace(/\\([nrtbf()\\])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[c]))
    .replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
}

// ---------------------------------------------------------------- render + metadata
function renderMarkdown(blocks, title) {
  const out = [];
  const hasH1 = blocks.some((b) => b.type === 'heading' && b.level === 1);
  if (title && !hasH1) out.push(`# ${title}`);
  for (const b of blocks) {
    switch (b.type) {
      case 'heading': out.push(`${'#'.repeat(b.level)} ${b.text}`); break;
      case 'paragraph': out.push(b.text); break;
      case 'quote': out.push(b.text.split('\n').map((l) => `> ${l}`).join('\n')); break;
      case 'list': out.push(b.items.map((item, i) => (b.ordered ? `${i + 1}. ${item}` : `- ${item}`)).join('\n')); break;
      case 'table': {
        const header = b.header.map(escapeCell);
        out.push([
          `| ${header.join(' | ')} |`,
          `| ${header.map(() => '---').join(' | ')} |`,
          ...b.rows.map((row) => `| ${b.header.map((_, i) => escapeCell(row[i] ?? '')).join(' | ')} |`),
        ].join('\n'));
        break;
      }
      case 'code': out.push('```' + (b.language || '') + '\n' + b.text + '\n```'); break;
      case 'image': out.push(`![${b.alt}](${b.src})`); break;
      case 'rule': out.push('---'); break;
    }
  }
  return out.join('\n\n') + '\n';
}
function summarise(blocks, markdown) {
  const headings = blocks.filter((b) => b.type === 'heading').map((b) => ({ level: b.level, text: b.text }));
  return {
    blocks: blocks.length,
    headings: headings.length,
    outline: headings,
    tables: blocks.filter((b) => b.type === 'table').length,
    lists: blocks.filter((b) => b.type === 'list').length,
    codeBlocks: blocks.filter((b) => b.type === 'code').length,
    images: blocks.filter((b) => b.type === 'image').length,
    links: (markdown.match(/\[[^\]]+\]\([^)]+\)/g) || []).length,
    words: countWords(markdown),
    characters: markdown.length,
    approxTokens: approxTokens(markdown),
  };
}

// ---------------------------------------------------------------- chunking for RAG
function chunkBlocks(blocks, { maxTokens = 800, overlapTokens = 80 } = {}) {
  if (maxTokens < 50) throw new Error('maxTokens must be at least 50.');
  const chunks = [];
  const headingPath = [];
  let current = [];
  let currentTokens = 0;
  const flush = () => {
    if (!current.length) return;
    const text = renderMarkdown(current, null).trim();
    chunks.push({
      id: chunks.length + 1,
      headingPath: [...headingPath],
      text,
      approxTokens: approxTokens(text),
      blocks: current.length,
    });
    // Carry a small overlap tail into the next chunk.
    const tail = [];
    let tailTokens = 0;
    for (let i = current.length - 1; i >= 0 && tailTokens < overlapTokens; i--) {
      if (current[i].type === 'heading') break;
      tail.unshift(current[i]);
      tailTokens += approxTokens(renderMarkdown([current[i]], null));
    }
    current = tail;
    currentTokens = tailTokens;
  };
  for (const block of blocks) {
    if (block.type === 'heading') {
      if (current.some((b) => b.type !== 'heading')) flush();
      else { current = []; currentTokens = 0; }
      headingPath.length = block.level - 1;
      headingPath[block.level - 1] = block.text;
      current.push(block);
      currentTokens += approxTokens(block.text);
      continue;
    }
    const size = approxTokens(renderMarkdown([block], null));
    if (size > maxTokens && block.type === 'paragraph') {
      // Split an oversized paragraph on sentence boundaries.
      const rawSentences = block.text.match(/[^.!?]+[.!?]+["')\]]*\s*|\S[^.!?]*$/g) || [block.text];
      const sentences = [];
      for (const s of rawSentences) {
        if (approxTokens(s) <= maxTokens) { sentences.push(s); continue; }
        // No sentence breaks to lean on: split on word boundaries instead.
        let piece = '';
        for (const word of s.split(/\s+/)) {
          if (piece && approxTokens(piece + ' ' + word) > maxTokens) { sentences.push(piece); piece = word; }
          else piece = piece ? piece + ' ' + word : word;
        }
        if (piece) sentences.push(piece);
      }
      for (const sentence of sentences) {
        const sSize = approxTokens(sentence);
        if (currentTokens + sSize > maxTokens && current.some((b) => b.type !== 'heading')) flush();
        current.push({ type: 'paragraph', text: sentence.trim() });
        currentTokens += sSize;
      }
      continue;
    }
    if (currentTokens + size > maxTokens && current.some((b) => b.type !== 'heading')) flush();
    current.push(block);
    currentTokens += size;
  }
  if (current.some((b) => b.type !== 'heading')) {
    const text = renderMarkdown(current, null).trim();
    chunks.push({ id: chunks.length + 1, headingPath: [...headingPath], text, approxTokens: approxTokens(text), blocks: current.length });
  }
  return chunks;
}

// ---------------------------------------------------------------- entry point
function detectFormat(filename = '', buffer = null, text = '') {
  const ext = String(filename).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const byExt = { html: 'html', htm: 'html', md: 'markdown', markdown: 'markdown', txt: 'text', text: 'text', csv: 'csv', tsv: 'tsv', json: 'json', ndjson: 'ndjson', jsonl: 'ndjson', xml: 'xml', rss: 'rss', atom: 'rss', docx: 'docx', xlsx: 'xlsx', pptx: 'pptx', epub: 'epub', pdf: 'pdf' };
  if (ext && byExt[ext]) return byExt[ext];
  if (buffer && buffer.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buffer && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    try {
      const names = [...readZip(buffer).keys()];
      if (names.includes('word/document.xml')) return 'docx';
      if (names.some((n) => n.startsWith('xl/worksheets/'))) return 'xlsx';
      if (names.some((n) => n.startsWith('ppt/slides/'))) return 'pptx';
      if (names.includes('META-INF/container.xml')) return 'epub';
    } catch { /* fall through to text sniffing */ }
  }
  const head = (text || (buffer ? buffer.toString('utf8', 0, 4096) : '')).trimStart();
  if (/^<!doctype html|^<html[\s>]/i.test(head)) return 'html';
  if (/^<\?xml/i.test(head) || /^<(rss|feed)[\s>]/i.test(head)) return 'xml';
  if (/^[[{]/.test(head)) {
    try { JSON.parse(text || buffer.toString('utf8')); return 'json'; } catch { /* not JSON */ }
  }
  return 'text';
}

function convert(input, { filename = '', format = null, chunks = 0, maxTokens = 800 } = {}) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  const fmt = (format || detectFormat(filename, buffer)).toLowerCase();
  if (!FORMATS.includes(fmt)) throw new Error(`Unsupported format "${fmt}". Supported: ${FORMATS.join(', ')}.`);
  const warnings = [];
  const text = buffer.toString('utf8');
  let title = null, blocks = [];
  switch (fmt) {
    case 'html': ({ title, blocks } = parseHtml(text, warnings)); break;
    case 'markdown': blocks = parseMarkdown(text); break;
    case 'text': blocks = parseText(text); break;
    case 'csv': blocks = tableFromRows(parseDelimited(text, sniffDelimiter(text))); break;
    case 'tsv': blocks = tableFromRows(parseDelimited(text, '\t')); break;
    case 'json': {
      let value;
      try { value = JSON.parse(text); } catch (e) { throw new Error(`Invalid JSON: ${e.message}`); }
      blocks = jsonBlocks(value);
      break;
    }
    case 'ndjson': {
      const records = text.split(/\r?\n/).filter((l) => l.trim()).map((l, i) => {
        try { return JSON.parse(l); } catch { throw new Error(`Invalid JSON on NDJSON line ${i + 1}.`); }
      });
      blocks = jsonBlocks(records);
      break;
    }
    case 'xml': case 'rss': ({ title, blocks } = parseXml(text)); break;
    case 'docx': ({ title, blocks } = parseDocx(buffer, warnings)); break;
    case 'xlsx': ({ title, blocks } = parseXlsx(buffer, warnings)); break;
    case 'pptx': ({ title, blocks } = parsePptx(buffer)); break;
    case 'epub': ({ title, blocks } = parseEpub(buffer, warnings)); break;
    case 'pdf': ({ title, blocks } = parsePdf(buffer, warnings)); break;
  }
  if (!title) title = blocks.find((b) => b.type === 'heading' && b.level === 1)?.text || null;
  const markdown = renderMarkdown(blocks, title);
  const result = {
    format: fmt,
    filename: filename || null,
    title,
    markdown,
    blocks,
    metadata: summarise(blocks, markdown),
    warnings,
  };
  if (chunks) result.chunks = chunkBlocks(blocks, { maxTokens });
  return result;
}

module.exports = { convert, chunkBlocks, renderMarkdown, detectFormat, parseHtml, parseText, parseMarkdown, parseDelimited, FORMATS, approxTokens };
