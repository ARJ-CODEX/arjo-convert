'use strict';
/* ARJO Convert core: pure conversion logic, shared by main process and tests.
   Only formats listed here are implemented; nothing else is advertised. */
const path = require('path');

const CAPS = Object.freeze({
  maxFileBytes: 100 * 1024 * 1024,
  maxTextBytes: 10 * 1024 * 1024,
  maxImagePixels: 60 * 1000 * 1000,
  maxCsvRows: 100000,
  maxCsvCols: 200,
  maxCsvCellChars: 100000,
  maxJsonDepth: 64,
  maxQueueItems: 200,
  maxZipEntries: 5000,
  maxZipUncompressedBytes: 500 * 1024 * 1024,
  maxZipEntryBytes: 200 * 1024 * 1024,
  maxZipRatio: 200,
  maxHistoryItems: 200,
  maxPresets: 50,
});

const IMAGE_FORMATS = ['png', 'jpg', 'webp'];
const TEXT_FORMATS = ['md', 'txt', 'html', 'json', 'csv'];
const ALL_FORMATS = [...IMAGE_FORMATS, ...TEXT_FORMATS, 'zip'];

/* Real conversion matrix. Same-format is excluded (no fake conversion). */
const TARGETS = Object.freeze({
  png: ['jpg', 'webp', 'zip'],
  jpg: ['png', 'webp', 'zip'],
  webp: ['png', 'jpg', 'zip'],
  md: ['html', 'txt', 'zip'],
  txt: ['md', 'html', 'zip'],
  html: ['md', 'txt', 'zip'],
  json: ['csv', 'txt', 'html', 'md', 'zip'],
  csv: ['json', 'html', 'md', 'txt', 'zip'],
  zip: ['extract'],
});

function normalizeExt(nameOrExt) {
  if (typeof nameOrExt !== 'string') return '';
  let e = nameOrExt.trim().toLowerCase();
  if (e.includes('.')) e = e.slice(e.lastIndexOf('.') + 1);
  if (e === 'jpeg') e = 'jpg';
  if (e === 'markdown') e = 'md';
  if (e === 'htm') e = 'html';
  return e;
}
function isSupported(ext) { return ALL_FORMATS.includes(normalizeExt(ext)); }
function targetsFor(ext) { return [...(TARGETS[normalizeExt(ext)] || [])]; }
function kindOf(ext) {
  const e = normalizeExt(ext);
  if (IMAGE_FORMATS.includes(e)) return 'image';
  if (TEXT_FORMATS.includes(e)) return 'text';
  if (e === 'zip') return 'archive';
  return 'unknown';
}
function assertConversion(from, to) {
  const f = normalizeExt(from); const t = normalizeExt(to);
  if (!isSupported(f)) throw new Error(`Unsupported input format: ${f || '(none)'}.`);
  if (!targetsFor(f).includes(t)) {
    throw new Error(`Conversion from ${f} to ${t || '(none)'} is not supported.`);
  }
  return { from: f, to: t };
}

/* ---------- text helpers ---------- */
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/gi, ' ').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');
}
function safeCodePoint(n) {
  if (!Number.isFinite(n) || n < 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return '\uFFFD';
  try { return String.fromCodePoint(n); } catch { return '\uFFFD'; }
}
function stripBom(s) { return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s; }
function assertTextSize(buf) {
  if (buf.length > CAPS.maxTextBytes) {
    throw new Error(`Text file is too large (limit ${Math.round(CAPS.maxTextBytes / 1048576)} MB).`);
  }
}
function decodeText(buf) {
  assertTextSize(buf);
  if (buf.includes(0)) throw new Error('File contains binary data and is not valid text.');
  const s = stripBom(buf.toString('utf8'));
  // Reject mostly-invalid UTF-8 (replacement-char flood) as corrupt.
  const bad = (s.match(/\uFFFD/g) || []).length;
  if (bad > 0 && bad / Math.max(1, s.length) > 0.02) {
    throw new Error('File is not valid UTF-8 text.');
  }
  return s;
}

/* ---------- CSV ---------- */
function detectDelimiter(text) {
  const first = text.split(/\r\n|\r|\n/, 1)[0] || '';
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQ = false;
  for (const ch of first) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in counts) counts[ch]++;
  }
  let best = ','; let bestN = 0;
  for (const [d, n] of Object.entries(counts)) if (n > bestN) { best = d; bestN = n; }
  return best;
}
function parseCsv(text, delimiter) {
  const src = stripBom(String(text));
  const delim = delimiter && delimiter !== 'auto' ? delimiter : detectDelimiter(src);
  if (![',', ';', '\t'].includes(delim)) throw new Error('Unsupported CSV delimiter.');
  const rows = []; let row = []; let cell = ''; let inQuotes = false; let i = 0;
  const pushCell = () => {
    if (cell.length > CAPS.maxCsvCellChars) throw new Error('A CSV cell is too large.');
    row.push(cell); cell = '';
    if (row.length > CAPS.maxCsvCols) throw new Error(`CSV has too many columns (limit ${CAPS.maxCsvCols}).`);
  };
  const pushRow = () => {
    pushCell();
    // Skip a single trailing empty row from final newline.
    if (!(rows.length === 0 && row.length === 1 && row[0] === '' && src.trim() === '')) rows.push(row);
    row = [];
    if (rows.length > CAPS.maxCsvRows) throw new Error(`CSV has too many rows (limit ${CAPS.maxCsvRows}).`);
  };
  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === '') { inQuotes = true; i++; continue; }
    if (ch === delim) { pushCell(); i++; continue; }
    if (ch === '\r') { if (src[i + 1] === '\n') i++; pushRow(); i++; continue; }
    if (ch === '\n') { pushRow(); i++; continue; }
    cell += ch; i++;
  }
  if (inQuotes) throw new Error('Corrupt CSV: unterminated quoted field.');
  if (cell !== '' || row.length > 0) pushRow();
  // Drop fully-empty trailing rows.
  while (rows.length && rows[rows.length - 1].every(c => c === '')) rows.pop();
  if (!rows.length) throw new Error('CSV file is empty.');
  const width = Math.max(...rows.map(r => r.length));
  for (const r of rows) while (r.length < width) r.push('');
  return rows;
}
function serializeCsv(rows, delimiter = ',') {
  if (![',', ';', '\t'].includes(delimiter)) throw new Error('Unsupported CSV delimiter.');
  return rows.map(r => r.map(c => {
    let s = c === null || c === undefined ? '' : String(c);
    // Spreadsheet formula injection: a text cell starting (after optional
    // whitespace) with = + - @ would run as a formula when the CSV is opened
    // in a spreadsheet. Prefix it with an apostrophe, except plain numbers.
    if (/^[\s]*[=+\-@]/.test(s) && !/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(s.trim())) {
      s = "'" + s;
    }
    return /["\r\n]/.test(s) || s.includes(delimiter) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(delimiter)).join('\r\n') + '\r\n';
}
function inferValue(s) {
  if (s === '') return null;
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s); if (Number.isFinite(n)) return n;
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  return s;
}
function csvToObjects(rows, { inferTypes = false } = {}) {
  if (!rows.length) throw new Error('CSV file is empty.');
  const used = new Set();
  const headers = rows[0].map((h, idx) => {
    const base = String(h).trim() || `column_${idx + 1}`;
    let name = base; let n = 1;
    // Generated names must not collide with a later real header either
    // (e.g. "a,a_2,a" must keep all three columns).
    while (used.has(name)) name = `${base}_${++n}`;
    used.add(name);
    return name;
  });
  return rows.slice(1).map(r => {
    // Null-prototype object so a "__proto__" header is kept as data instead
    // of being swallowed by the prototype setter.
    const obj = Object.create(null);
    headers.forEach((h, idx) => { obj[h] = inferTypes ? inferValue(r[idx] ?? '') : (r[idx] ?? ''); });
    return obj;
  });
}
function jsonDepth(v, depth = 0) {
  if (depth > CAPS.maxJsonDepth) throw new Error('JSON is nested too deeply.');
  if (Array.isArray(v)) v.forEach(x => jsonDepth(x, depth + 1));
  else if (v && typeof v === 'object') Object.values(v).forEach(x => jsonDepth(x, depth + 1));
  return depth;
}
function parseJson(text) {
  let v;
  try { v = JSON.parse(stripBom(String(text))); }
  catch (e) { throw new Error('Corrupt JSON: ' + e.message); }
  jsonDepth(v);
  return v;
}
function objectsToCsvRows(value) {
  if (Array.isArray(value)) {
    if (!value.length) throw new Error('JSON array is empty; there is nothing to convert to CSV.');
    if (value.every(r => Array.isArray(r))) {
      const width = Math.max(...value.map(r => r.length));
      if (!width) throw new Error('JSON array is empty; there is nothing to convert to CSV.');
      if (width > CAPS.maxCsvCols) throw new Error(`JSON has too many fields (limit ${CAPS.maxCsvCols}).`);
      if (value.length > CAPS.maxCsvRows) throw new Error(`JSON has too many rows (limit ${CAPS.maxCsvRows}).`);
      // Pad ragged rows so HTML/Markdown tables do not drop trailing cells.
      return value.map(r => Array.from({ length: width }, (_, i) => {
        const c = r[i];
        if (c !== null && c !== undefined && typeof c === 'object') throw new Error('Nested JSON values cannot be written to CSV.');
        return c === null || c === undefined ? '' : String(c);
      }));
    }
    if (!value.every(r => r && typeof r === 'object' && !Array.isArray(r))) {
      throw new Error('JSON to CSV needs an array of objects, an array of arrays, or one object.');
    }
    const headers = [];
    for (const obj of value) for (const k of Object.keys(obj)) if (!headers.includes(k)) headers.push(k);
    if (headers.length > CAPS.maxCsvCols) throw new Error(`JSON has too many fields (limit ${CAPS.maxCsvCols}).`);
    if (value.length + 1 > CAPS.maxCsvRows) throw new Error(`JSON has too many rows (limit ${CAPS.maxCsvRows}).`);
    const rows = [headers];
    for (const obj of value) {
      rows.push(headers.map(h => {
        const c = obj[h];
        if (c !== null && c !== undefined && typeof c === 'object') {
          throw new Error(`Nested JSON value in field "${h}" cannot be written to CSV.`);
        }
        return c === null || c === undefined ? '' : String(c);
      }));
    }
    return rows;
  }
  if (value && typeof value === 'object') {
    const rows = [['key', 'value']];
    for (const [k, c] of Object.entries(value)) {
      if (c !== null && typeof c === 'object') throw new Error(`Nested JSON value in field "${k}" cannot be written to CSV.`);
      rows.push([k, c === null ? '' : String(c)]);
    }
    if (rows.length === 1) throw new Error('JSON object is empty; there is nothing to convert to CSV.');
    return rows;
  }
  throw new Error('JSON to CSV needs an array of objects, an array of arrays, or one object.');
}

/* ---------- Markdown / HTML / plain text ---------- */
function inlineMdToHtml(s) {
  const codeSpans = [];
  let out = escapeHtml(String(s).replace(/\u0000/g, '')).replace(/`([^`]+)`/g, (_, c) => {
    codeSpans.push(c); return `\u0000${codeSpans.length - 1}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
    (_, label, url) => `<a href="${url.replace(/"/g, '%22')}">${label}</a>`);
  // Any remaining link syntax has an unsafe or unsupported target: keep the label only.
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__([^_]+)__(?![\w])/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    // Underscore emphasis only at word boundaries, so snake_case_name
    // identifiers are not mangled into emphasis.
    .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, '$1<em>$2</em>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${codeSpans[Number(n)]}</code>`);
  return out;
}
function isMdTableSeparator(line) {
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-') && line.includes('|');
}
function splitMdRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  // Protect escaped pipes before splitting, or "x\|y" becomes two cells.
  return s.replace(/\\\|/g, '\u0002').split('|')
    .map(c => c.trim().replace(/\u0002/g, '|'));
}
function mdToHtml(md) {
  const lines = stripBom(String(md)).replace(/\r\n?/g, '\n').split('\n');
  const html = []; let i = 0; let para = [];
  const flushPara = () => {
    if (para.length) { html.push(`<p>${inlineMdToHtml(para.join(' '))}</p>`); para = []; }
  };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      flushPara(); const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { buf.push(lines[i]); i++; }
      i++; // closing fence (or EOF: unterminated fence still renders its content)
      html.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`); continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) { flushPara(); const n = heading[1].length; html.push(`<h${n}>${inlineMdToHtml(heading[2].trim())}</h${n}>`); i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushPara(); html.push('<hr>'); i++; continue; }
    if (line.includes('|') && i + 1 < lines.length && isMdTableSeparator(lines[i + 1])) {
      flushPara();
      const head = splitMdRow(line); i += 2; const body = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') { body.push(splitMdRow(lines[i])); i++; }
      html.push('<table><thead><tr>' + head.map(c => `<th>${inlineMdToHtml(c)}</th>`).join('') + '</tr></thead><tbody>' +
        body.map(r => '<tr>' + head.map((_, idx) => `<td>${inlineMdToHtml(r[idx] || '')}</td>`).join('') + '</tr>').join('') +
        '</tbody></table>');
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      flushPara(); const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*+]\s+/, '')); i++; }
      html.push('<ul>' + items.map(x => `<li>${inlineMdToHtml(x)}</li>`).join('') + '</ul>'); continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      flushPara(); const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*\d+[.)]\s+/, '')); i++; }
      html.push('<ol>' + items.map(x => `<li>${inlineMdToHtml(x)}</li>`).join('') + '</ol>'); continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushPara(); const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
      html.push(`<blockquote><p>${inlineMdToHtml(buf.join(' '))}</p></blockquote>`); continue;
    }
    if (line.trim() === '') { flushPara(); i++; continue; }
    para.push(line.trim()); i++;
  }
  flushPara();
  return html.join('\n');
}
function wrapHtmlDocument(title, bodyHtml) {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    `<title>${escapeHtml(title || 'Converted document')}</title>\n</head>\n<body>\n${bodyHtml}\n</body>\n</html>\n`;
}
function stripInlineMd(s) {
  return s.replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^\w])__([^_]+)__(?![\w])/g, '$1$2')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, '$1$2');
}
function mdToTxt(md) {
  const lines = stripBom(String(md)).replace(/\r\n?/g, '\n').split('\n');
  const out = []; let inFence = false;
  for (const line of lines) {
    if (/^```/.test(line.trim())) { inFence = !inFence; continue; }
    if (inFence) { out.push(line); continue; }
    if (isMdTableSeparator(line)) continue;
    let s = line.replace(/^#{1,6}\s+/, '').replace(/^\s*>\s?/, '')
      .replace(/^\s*[-*+]\s+/, '- ').replace(/^\s*(\d+)[.)]\s+/, '$1. ');
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(s)) s = '---';
    if (s.includes('|') && s.trim().startsWith('|')) s = splitMdRow(s).join('\t');
    out.push(stripInlineMd(s));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
function txtToMd(txt) {
  const blocks = stripBom(String(txt)).replace(/\r\n?/g, '\n').split(/\n{2,}/)
    .map(b => b.trim()).filter(Boolean);
  if (!blocks.length) throw new Error('Text file is empty.');
  return blocks.map(b => b.split('\n').map(l => l.trim()).join(' ')).join('\n\n') + '\n';
}
function txtToHtml(txt, title) {
  const blocks = stripBom(String(txt)).replace(/\r\n?/g, '\n').split(/\n{2,}/)
    .map(b => b.trim()).filter(Boolean);
  if (!blocks.length) throw new Error('Text file is empty.');
  const body = blocks.map(b => `<p>${b.split('\n').map(l => escapeHtml(l.trim())).join('<br>\n')}</p>`).join('\n');
  return wrapHtmlDocument(title, body);
}
function cleanHtmlForParse(html) {
  return String(html).replace(/[\u0000\u0001]/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|noscript|iframe|object|embed|form)[\s\S]*?<\/\1\s*>/gi, '')
    // An unclosed script/style/etc. runs to end of file in a browser; its
    // text must not leak into the converted output either.
    .replace(/<(script|style|noscript|iframe|object|embed)\b[\s\S]*$/gi, '')
    .replace(/<(script|style|link|meta|input|img)[^>]*\/?>/gi, (m, tag) => {
      if (tag.toLowerCase() === 'img') {
        const alt = m.match(/alt\s*=\s*"([^"]*)"/i) || m.match(/alt\s*=\s*'([^']*)'/i);
        return alt && alt[1] ? ` ${alt[1]} ` : '';
      }
      return '';
    });
}
function htmlToTxt(html) {
  let s = cleanHtmlForParse(html);
  s = s.replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre|section|article|header|footer)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<hr[^>]*>/gi, '\n---\n')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s).split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (!s) throw new Error('HTML file contains no readable text.');
  return s + '\n';
}
function htmlToMd(html) {
  let s = cleanHtmlForParse(html);
  const pres = [];
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    pres.push(decodeEntities(inner.replace(/<[^>]+>/g, '')));
    return `\n\u0001${pres.length - 1}\u0001\n`;
  });
  // Tables first, while cell markup is still present.
  s = s.replace(/<table[\s\S]*?<\/table>/gi, table => {
    const rows = [];
    for (const tr of table.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
      const cells = [...tr.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)]
        .map(m => decodeEntities(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'));
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const width = Math.max(...rows.map(r => r.length));
    const norm = rows.map(r => { while (r.length < width) r.push(''); return r; });
    return '\n\n| ' + norm[0].join(' | ') + ' |\n| ' + norm[0].map(() => '---').join(' | ') + ' |\n' +
      norm.slice(1).map(r => '| ' + r.join(' | ') + ' |').join('\n') + '\n\n';
  });
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_, n, inner) => `\n\n${'#'.repeat(Number(n))} ${inner.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<a\s[^>]*href\s*=\s*"(https?:\/\/[^"]+|mailto:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      (_, url, label) => `[${label.replace(/<[^>]+>/g, '').trim()}](${url})`)
    .replace(/<a\s[^>]*href\s*=\s*'(https?:\/\/[^']+|mailto:[^']+)'[^>]*>([\s\S]*?)<\/a>/gi,
      (_, url, label) => `[${label.replace(/<[^>]+>/g, '').trim()}](${url})`)
    .replace(/<a[^>]*>([\s\S]*?)<\/a>/gi, '$1')
    .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi,
      (_, inner) => '\n\n' + inner.replace(/<\/?p[^>]*>/gi, '').trim().split('\n').map(l => '> ' + l.trim()).join('\n') + '\n\n')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${inner.replace(/<[^>]+>/g, '').trim()}`)
    .replace(/<hr[^>]*>/gi, '\n\n---\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|ul|ol|section|article)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s)
    .replace(/\u0001(\d+)\u0001/g, (_, n) => '```\n' + (pres[Number(n)] || '').replace(/\n$/, '') + '\n```')
    .split('\n').map(l => l.replace(/[ \t]+$/g, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (!s) throw new Error('HTML file contains no readable text.');
  return s + '\n';
}
function rowsToHtmlTable(rows) {
  if (!rows.length) throw new Error('There is no tabular data to convert.');
  const [head, ...body] = rows;
  return '<table>\n<thead><tr>' + head.map(c => `<th>${escapeHtml(c)}</th>`).join('') + '</tr></thead>\n<tbody>\n' +
    body.map(r => '<tr>' + head.map((_, i) => `<td>${escapeHtml(r[i] ?? '')}</td>`).join('') + '</tr>').join('\n') +
    '\n</tbody>\n</table>';
}
function rowsToMdTable(rows) {
  if (!rows.length) throw new Error('There is no tabular data to convert.');
  const esc = c => String(c ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const [head, ...body] = rows;
  return '| ' + head.map(esc).join(' | ') + ' |\n| ' + head.map(() => '---').join(' | ') + ' |\n' +
    body.map(r => '| ' + head.map((_, i) => esc(r[i])).join(' | ') + ' |').join('\n') + '\n';
}

function convertText(text, from, to, opts = {}) {
  const { from: f, to: t } = assertConversion(from, to);
  if (kindOf(f) !== 'text' || kindOf(t) !== 'text') throw new Error('Text conversion needs text formats.');
  const title = opts.title || 'Converted document';
  const src = stripBom(String(text));
  if (src.trim() === '' && f !== 'json') throw new Error('Input file is empty.');
  switch (`${f}>${t}`) {
    case 'md>html': return wrapHtmlDocument(title, mdToHtml(src));
    case 'md>txt': return mdToTxt(src);
    case 'txt>md': return txtToMd(src);
    case 'txt>html': return txtToHtml(src, title);
    case 'html>md': return htmlToMd(src);
    case 'html>txt': return htmlToTxt(src);
    case 'json>txt': return JSON.stringify(parseJson(src), null, 2) + '\n';
    case 'json>csv': return serializeCsv(objectsToCsvRows(parseJson(src)), opts.delimiterOut || ',');
    case 'json>html': {
      const v = parseJson(src);
      try { return wrapHtmlDocument(title, rowsToHtmlTable(objectsToCsvRows(v))); }
      catch { return wrapHtmlDocument(title, `<pre>${escapeHtml(JSON.stringify(v, null, 2))}</pre>`); }
    }
    case 'json>md': {
      const v = parseJson(src);
      try { return rowsToMdTable(objectsToCsvRows(v)); }
      catch { return '```json\n' + JSON.stringify(v, null, 2) + '\n```\n'; }
    }
    case 'csv>json': return JSON.stringify(csvToObjects(parseCsv(src, opts.delimiter), opts), null, 2) + '\n';
    case 'csv>html': return wrapHtmlDocument(title, rowsToHtmlTable(parseCsv(src, opts.delimiter)));
    case 'csv>md': return rowsToMdTable(parseCsv(src, opts.delimiter));
    case 'csv>txt': return parseCsv(src, opts.delimiter).map(r => r.join('\t')).join('\n') + '\n';
    default: throw new Error(`Conversion from ${f} to ${t} is not supported.`);
  }
}

/* ---------- images (sharp) ---------- */
function sniffImageFormat(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}
async function convertImage(buf, from, to, opts = {}) {
  const { from: f, to: t } = assertConversion(from, to);
  if (kindOf(f) !== 'image' || kindOf(t) !== 'image') throw new Error('Image conversion needs image formats.');
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new Error('Image file is empty.');
  if (buf.length > CAPS.maxFileBytes) throw new Error('Image file is too large.');
  const sniffed = sniffImageFormat(buf);
  if (!sniffed) throw new Error('File is not a valid PNG, JPG or WebP image.');
  if (sniffed !== f) throw new Error(`File content is ${sniffed.toUpperCase()} but its name says ${f.toUpperCase()}. Rename it and try again.`);
  let sharp;
  try { sharp = require('sharp'); } catch { throw new Error('Image engine is unavailable in this build.'); }
  const quality = clampInt(opts.quality, 1, 100, 85);
  let pipeline = sharp(buf, { limitInputPixels: CAPS.maxImagePixels, failOn: 'error' });
  let meta;
  try { meta = await pipeline.metadata(); }
  catch { throw new Error('Corrupt image: it could not be decoded.'); }
  if (!meta.width || !meta.height) throw new Error('Corrupt image: no dimensions could be read.');
  if (meta.pages && meta.pages > 1) {
    throw new Error('Animated images are not supported; converting would silently drop frames.');
  }
  if (meta.width * meta.height > CAPS.maxImagePixels) throw new Error('Image dimensions are too large.');
  pipeline = sharp(buf, { limitInputPixels: CAPS.maxImagePixels, failOn: 'error' }).rotate();
  const width = clampInt(opts.width, 1, 20000, 0);
  const height = clampInt(opts.height, 1, 20000, 0);
  if (width || height) {
    // Width/height are maximums: never enlarge a smaller image.
    pipeline = pipeline.resize(width || null, height || null, { fit: 'inside', withoutEnlargement: true });
  }
  if (t === 'jpg') pipeline = pipeline.flatten({ background: '#0b0b0f' }).jpeg({ quality, mozjpeg: true });
  else if (t === 'webp') pipeline = pipeline.webp({ quality });
  else pipeline = pipeline.png({ compressionLevel: 9 });
  let data;
  try { data = await pipeline.toBuffer(); }
  catch { throw new Error('Corrupt image: conversion failed while decoding.'); }
  if (!data.length || sniffImageFormat(data) !== t) throw new Error('Image conversion produced invalid output.');
  return data;
}
function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n === 0 && fallback === 0) return fallback;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/* ---------- ZIP (adm-zip) ---------- */
function loadZip() {
  try { return require('adm-zip'); } catch { throw new Error('Archive engine is unavailable in this build.'); }
}
function sanitizeZipEntryName(name) {
  const clean = String(name).replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.split('/').filter(p => p !== '' && p !== '.');
  if (!parts.length || parts.some(p => p === '..')) return null;
  return parts.join('/');
}
function createZipBuffer(entries) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('Nothing to put in the archive.');
  if (entries.length > CAPS.maxZipEntries) throw new Error(`Too many files for one archive (limit ${CAPS.maxZipEntries}).`);
  const AdmZip = loadZip();
  const zip = new AdmZip();
  const used = new Set();
  let total = 0;
  for (const entry of entries) {
    const name = sanitizeZipEntryName(entry.name);
    if (!name) throw new Error(`Unsafe archive entry name: ${entry.name}`);
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '');
    total += data.length;
    if (total > CAPS.maxZipUncompressedBytes) throw new Error('Archive content is too large.');
    zip.addFile(uniqueName(used, name), data);
  }
  return zip.toBuffer();
}
function inspectZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error('File is not a valid ZIP archive.');
  }
  const AdmZip = loadZip();
  let zip; let entries;
  try { zip = new AdmZip(buf); entries = zip.getEntries(); }
  catch { throw new Error('Corrupt ZIP archive: it could not be opened (it may contain duplicate or damaged entries).'); }
  if (entries.length > CAPS.maxZipEntries) throw new Error(`Archive has too many entries (limit ${CAPS.maxZipEntries}).`);
  let total = 0;
  const list = [];
  for (const entry of entries) {
    const name = sanitizeZipEntryName(entry.entryName);
    if (!name && !entry.isDirectory) throw new Error(`Unsafe path in archive: ${entry.entryName}`);
    if (entry.isDirectory) continue;
    const size = entry.header && entry.header.size ? entry.header.size : 0;
    const compressed = entry.header && entry.header.compressedSize ? entry.header.compressedSize : 0;
    if (size > CAPS.maxZipEntryBytes) throw new Error(`Archive entry "${name}" is too large.`);
    total += size;
    if (total > CAPS.maxZipUncompressedBytes) throw new Error('Archive expands to too much data.');
    if (compressed > 0 && size / compressed > CAPS.maxZipRatio && size > 10 * 1024 * 1024) {
      throw new Error(`Archive entry "${name}" expands suspiciously (possible zip bomb).`);
    }
    list.push({ name, size, entry });
  }
  if (!list.length) throw new Error('ZIP archive contains no files.');
  return { zip, list, total };
}
/* ---------- output planning: never clobber a queued source ---------- */
async function lstatOrNull(p) {
  try { return await require('fs/promises').lstat(p); } catch { return null; }
}
/* Protected paths are the queued sources (and outputs already produced in
   this run). They are matched by resolved/real path and by inode, so a
   hard link or a symlink pointing at a queued source is protected too. */
async function protectedIndex(protectedPaths) {
  const fsp = require('fs/promises');
  const paths = new Set(); const inodes = new Set();
  for (const p of protectedPaths || []) {
    if (typeof p !== 'string' || !p) continue;
    paths.add(path.resolve(p));
    const real = await fsp.realpath(p).catch(() => null);
    if (real) paths.add(real);
    const st = await fsp.stat(p).catch(() => null);
    if (st) inodes.add(st.dev + ':' + st.ino);
  }
  return { paths, inodes };
}
async function isProtectedPath(candidate, index) {
  if (index.paths.has(path.resolve(candidate))) return true;
  if (!index.inodes.size) return false;
  const st = await require('fs/promises').stat(candidate).catch(() => null);
  return !!st && index.inodes.has(st.dev + ':' + st.ino);
}
/* Decide the final output path honouring the overwrite policy. A protected
   path (queued source / earlier output) is never overwritten and never
   skipped over: the result is renamed to a free "name (2).ext" instead,
   under every policy. Existence is tested with lstat, so a broken symlink
   counts as existing and is not silently replaced in rename/skip mode. */
async function planOutput(dir, wantedName, policy, protectedPaths = []) {
  const index = await protectedIndex(protectedPaths);
  const candidate = path.join(dir, wantedName);
  const existing = await lstatOrNull(candidate);
  const prot = await isProtectedPath(candidate, index);
  if (!prot && !existing) {
    return { path: candidate, skipped: false, existed: false, renamed: false, protectedRename: false };
  }
  if (!prot && policy === 'skip') {
    return { path: candidate, skipped: true, existed: true, renamed: false, protectedRename: false };
  }
  if (!prot && policy === 'overwrite') {
    return { path: candidate, skipped: false, existed: true, renamed: false, protectedRename: false };
  }
  const ext = path.extname(wantedName);
  const stem = ext ? wantedName.slice(0, -ext.length) : wantedName;
  let n = 1;
  for (;;) {
    const next = path.join(dir, `${stem} (${++n})${ext}`);
    if (!(await lstatOrNull(next)) && !(await isProtectedPath(next, index))) {
      return { path: next, skipped: false, existed: false, renamed: true, protectedRename: prot };
    }
  }
}
function tempSiblingPath(target, tag) {
  const rand = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  return path.join(path.dirname(target),
    `.${path.basename(target)}.${tag}-${process.pid}-${rand}`);
}
async function writeTempSibling(target, data, mode) {
  const fsp = require('fs/promises');
  for (let attempt = 0; attempt < 20; attempt++) {
    const tmp = tempSiblingPath(target, 'part');
    let handle;
    try { handle = await fsp.open(tmp, 'wx', 0o600); }
    catch (e) { if (e && e.code === 'EEXIST') continue; throw e; }
    try {
      await handle.writeFile(data);
      await handle.chmod(mode);
      await handle.sync();
      await handle.close(); handle = null;
      return tmp;
    } catch (e) {
      if (handle) await handle.close().catch(() => {});
      await fsp.unlink(tmp).catch(() => {});
      throw e;
    }
  }
  throw new Error('Could not create a temporary output file.');
}
async function syncDir(dir) {
  let handle;
  try {
    handle = await require('fs/promises').open(dir, 'r');
    await handle.sync();
  } catch { /* best effort durability */ }
  finally { if (handle) await handle.close().catch(() => {}); }
}
/* Atomically write data to target. Unless overwriteExisting is set (the
   caller planned an overwrite of a file that existed at planning time),
   an existing target is never clobbered: link() fails if it appeared in
   the meantime. If the target was replaced by a different file since
   planning, the write is refused instead of destroying the new file.
   The replaced file's permission bits are preserved. */
async function writeAtomic(target, data, { overwriteExisting = false } = {}) {
  const fsp = require('fs/promises');
  const existing = await lstatOrNull(target);
  const mode = existing && existing.isFile() ? (existing.mode & 0o777)
    : (0o666 & ~process.umask());
  const tmp = await writeTempSibling(target, data, mode);
  try {
    const now = await lstatOrNull(target);
    if (overwriteExisting) {
      if (!existing && now) throw new Error('Output already exists; nothing was overwritten.');
      if (existing && now && (now.dev !== existing.dev || now.ino !== existing.ino)) {
        throw new Error('Output changed while converting; nothing was overwritten.');
      }
      await fsp.rename(tmp, target);
    } else {
      try { await fsp.link(tmp, target); await fsp.unlink(tmp); }
      catch (e) {
        if ((e && e.code === 'EEXIST') || await lstatOrNull(target)) {
          throw new Error('Output already exists; nothing was overwritten.');
        }
        await fsp.rename(tmp, target); // filesystem without hard links
      }
    }
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
  await syncDir(path.dirname(target));
}

/* Extract into destDir (must exist), all-or-nothing. Every entry is
   validated (paths, collisions, folder/symlink/special-file targets,
   protected queued sources) and staged to a temporary file in its target
   folder before anything is committed. Committing moves each replaced
   file aside as a backup first, so a failure at any point rolls back:
   new files are removed and overwritten originals are restored byte for
   byte. A protected target (queued source, matched by path or inode) is
   renamed to a free "name (2).ext" even in overwrite mode, and duplicate
   entry names are renamed instead of destroying each other. Symlinked
   parent folders are refused, never followed; a symlinked target in
   overwrite mode is replaced itself, never followed. Returns written
   relative names. */
async function extractZip(buf, destDir, opts = {}) {
  const fsp = require('fs/promises');
  const { list } = inspectZip(buf);
  const destReal = await fsp.realpath(destDir);
  const index = await protectedIndex(opts.protectedPaths || []);
  const used = new Set();
  const planned = [];
  const candidateFree = async rel => {
    const target = path.resolve(destReal, rel);
    return !used.has(rel) && !(await lstatOrNull(target)) &&
      !(await isProtectedPath(target, index));
  };
  for (const item of list) {
    let rel = item.name;
    const target0 = path.resolve(destReal, rel);
    const mustRename = used.has(rel) || await isProtectedPath(target0, index) ||
      (!opts.overwrite && !!(await lstatOrNull(target0)));
    if (mustRename) {
      const dir = path.posix.dirname(rel); const base = path.posix.basename(rel);
      const ext = path.posix.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      let n = 1;
      do {
        rel = (dir === '.' ? '' : dir + '/') + `${stem} (${++n})${ext}`;
      } while (!(await candidateFree(rel)));
    }
    const target = path.resolve(destReal, rel);
    if (target !== destReal && !target.startsWith(destReal + path.sep)) {
      throw new Error(`Unsafe path in archive: ${item.name}`);
    }
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const ancRel = parts.slice(0, i).join('/');
      if (planned.some(p => p.rel === ancRel)) {
        throw new Error(`Archive contains both a file and a folder named "${ancRel}".`);
      }
      const anc = await lstatOrNull(path.join(destReal, ancRel));
      if (anc && anc.isSymbolicLink()) {
        throw new Error(`Unsafe path in archive: ${item.name} (destination contains a link).`);
      }
      if (anc && !anc.isDirectory()) {
        throw new Error(`Cannot extract "${item.name}": a file blocks the folder "${ancRel}".`);
      }
    }
    if (planned.some(p => p.rel.startsWith(rel + '/'))) {
      throw new Error(`Archive contains both a file and a folder named "${rel}".`);
    }
    const existing = await lstatOrNull(target);
    if (existing && existing.isDirectory()) {
      throw new Error(`Cannot extract "${item.name}": a folder with that name already exists.`);
    }
    if (existing && !existing.isFile() && !existing.isSymbolicLink()) {
      throw new Error(`Cannot extract "${item.name}": a special file with that name already exists.`);
    }
    if (existing && existing.isSymbolicLink() && !opts.overwrite) {
      throw new Error(`Cannot extract "${item.name}": a link with that name already exists.`);
    }
    planned.push({
      name: item.name, rel, target, entry: item.entry,
      existed: !!existing,
      dev: existing ? existing.dev : 0, ino: existing ? existing.ino : 0,
      mode: existing && existing.isFile() ? (existing.mode & 0o777) : (0o666 & ~process.umask()),
      tmp: null, backup: null, backedUp: false, committed: false,
    });
    used.add(rel);
  }
  const createdDirs = [];
  try {
    // Stage: create parent folders and write every entry to a temp file
    // beside its target. Originals are still untouched here.
    let actualTotal = 0;
    for (const p of planned) {
      const parts = p.rel.split('/');
      for (let i = 1; i < parts.length; i++) {
        const ancPath = path.join(destReal, parts.slice(0, i).join('/'));
        const anc = await lstatOrNull(ancPath);
        if (!anc) { await fsp.mkdir(ancPath); createdDirs.push(ancPath); }
        else if (anc.isSymbolicLink() || !anc.isDirectory()) {
          throw new Error(`Unsafe path in archive: ${p.name} (destination changed).`);
        }
      }
      const parentReal = await fsp.realpath(path.dirname(p.target));
      if (parentReal !== destReal && !parentReal.startsWith(destReal + path.sep)) {
        throw new Error(`Unsafe path in archive: ${p.name} (destination contains a link pointing outside).`);
      }
      let data;
      try { data = p.entry.getData(); } catch { throw new Error(`Corrupt ZIP entry: ${p.name}`); }
      if (data.length > CAPS.maxZipEntryBytes) throw new Error(`Archive entry "${p.name}" is too large.`);
      actualTotal += data.length;
      if (actualTotal > CAPS.maxZipUncompressedBytes) throw new Error('Archive expands to too much data.');
      p.tmp = await writeTempSibling(p.target, data, p.mode);
    }
    // Commit: move each original aside, then rename the staged file in.
    for (const p of planned) {
      const now = await lstatOrNull(p.target);
      if (!p.existed && now) {
        throw new Error(`Cannot extract "${p.name}": the output appeared while extracting; nothing was overwritten.`);
      }
      if (p.existed && now && (now.dev !== p.dev || now.ino !== p.ino)) {
        throw new Error(`Cannot extract "${p.name}": the existing file changed while extracting; nothing was overwritten.`);
      }
      if (p.existed && !now) p.existed = false; // removed externally meanwhile
      if (p.existed) {
        p.backup = tempSiblingPath(p.target, 'backup');
        await fsp.rename(p.target, p.backup);
        p.backedUp = true;
      }
      await fsp.rename(p.tmp, p.target);
      p.tmp = null; p.committed = true;
    }
  } catch (e) {
    // Roll back in reverse: remove committed new files, restore originals,
    // drop staged temps and folders this call created.
    for (const p of [...planned].reverse()) {
      if (p.committed) await fsp.unlink(p.target).catch(() => {});
      if (p.backedUp && p.backup) {
        await fsp.rename(p.backup, p.target).catch(() => {});
      }
      if (p.tmp) await fsp.unlink(p.tmp).catch(() => {});
    }
    for (const dir of [...createdDirs].reverse()) {
      await fsp.rmdir(dir).catch(() => {});
    }
    throw e;
  }
  for (const p of planned) {
    if (p.backup) await fsp.unlink(p.backup).catch(() => {});
  }
  await syncDir(destReal);
  return planned.map(p => p.rel);
}

/* ---------- names, settings, presets, history, queue ---------- */
function sanitizeBaseName(name) {
  let s = String(name || 'converted').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '').trim();
  if (!s) s = 'converted';
  if (s.length > 120) s = s.slice(0, 120).trim();
  return s;
}
function outputFileName(inputName, target) {
  const base = path.basename(String(inputName || 'converted'));
  const ext = path.extname(base);
  const stem = sanitizeBaseName(ext ? base.slice(0, -ext.length) : base);
  if (target === 'extract') return stem;
  return `${stem}.${normalizeExt(target)}`;
}
function uniqueName(used, name) {
  if (!used.has(name)) { used.add(name); return name; }
  const ext = path.posix.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let n = 1; let candidate;
  do { candidate = `${stem} (${++n})${ext}`; } while (used.has(candidate));
  used.add(candidate); return candidate;
}
const BUILTIN_PRESETS = Object.freeze([
  { id: 'web-images', name: 'Web images (WebP, quality 82, max width 1920)', builtin: true,
    target: 'webp', quality: 82, width: 1920, height: 0 },
  { id: 'small-jpg', name: 'Small JPG (quality 70, max width 1280)', builtin: true,
    target: 'jpg', quality: 70, width: 1280, height: 0 },
  { id: 'lossless-png', name: 'PNG (full size)', builtin: true,
    target: 'png', quality: 100, width: 0, height: 0 },
  { id: 'docs-html', name: 'Documents to HTML', builtin: true,
    target: 'html', quality: 85, width: 0, height: 0 },
  { id: 'data-json', name: 'Data to JSON', builtin: true,
    target: 'json', quality: 85, width: 0, height: 0 },
  { id: 'archive-zip', name: 'Archive each file as ZIP', builtin: true,
    target: 'zip', quality: 85, width: 0, height: 0 },
]);
function normalizePreset(p, { builtin = false } = {}) {
  if (!p || typeof p !== 'object') return null;
  const name = String(p.name || '').trim().slice(0, 80);
  const target = normalizeExt(p.target);
  if (!name || !ALL_FORMATS.includes(target)) return null;
  const id = /^[A-Za-z0-9_-]{1,64}$/.test(String(p.id || '')) ? String(p.id)
    : 'preset-' + Math.abs([...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)).toString(36);
  return { id, name, builtin: !!builtin, target,
    quality: clampInt(p.quality, 1, 100, 85),
    width: clampInt(p.width, 0, 20000, 0) || 0,
    height: clampInt(p.height, 0, 20000, 0) || 0 };
}
function normalizePresets(list) {
  const out = BUILTIN_PRESETS.map(p => normalizePreset(p, { builtin: true }));
  const ids = new Set(out.map(p => p.id));
  if (Array.isArray(list)) {
    for (const raw of list) {
      if (raw && raw.builtin) continue;
      const p = normalizePreset(raw);
      if (p && !ids.has(p.id) && out.length < CAPS.maxPresets) { out.push(p); ids.add(p.id); }
    }
  }
  return out;
}
const DEFAULT_SETTINGS = Object.freeze({
  quality: 85, width: 0, height: 0, overwrite: 'rename',
  delimiter: 'auto', inferTypes: false, outputDir: '',
});
function normalizeSettings(s) {
  const src = s && typeof s === 'object' ? s : {};
  return {
    quality: clampInt(src.quality, 1, 100, DEFAULT_SETTINGS.quality),
    width: clampInt(src.width, 0, 20000, 0) || 0,
    height: clampInt(src.height, 0, 20000, 0) || 0,
    overwrite: ['rename', 'skip', 'overwrite'].includes(src.overwrite) ? src.overwrite : 'rename',
    delimiter: ['auto', ',', ';', '\t'].includes(src.delimiter) ? src.delimiter : 'auto',
    inferTypes: src.inferTypes === true,
    outputDir: typeof src.outputDir === 'string' && path.isAbsolute(src.outputDir) ? src.outputDir : '',
  };
}
function normalizeHistory(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const h of list) {
    if (!h || typeof h !== 'object') continue;
    const name = String(h.name || '').slice(0, 200);
    const from = normalizeExt(h.from); const to = normalizeExt(h.to) || (h.to === 'extract' ? 'extract' : '');
    if (!name || !isSupported(from) || !(isSupported(to) || to === 'extract')) continue;
    out.push({
      name, from, to,
      ok: h.ok === true,
      message: String(h.message || '').slice(0, 300),
      output: String(h.output || '').slice(0, 500),
      at: Number.isFinite(h.at) ? h.at : 0,
      bytesIn: Number.isFinite(h.bytesIn) ? Math.max(0, h.bytesIn) : 0,
      bytesOut: Number.isFinite(h.bytesOut) ? Math.max(0, h.bytesOut) : 0,
    });
    if (out.length >= CAPS.maxHistoryItems) break;
  }
  return out;
}
const QUEUE_STATES = ['queued', 'running', 'done', 'failed', 'skipped', 'cancelled'];
function canTransition(from, to) {
  const allowed = {
    queued: ['running', 'cancelled', 'skipped'],
    running: ['done', 'failed', 'cancelled', 'skipped'],
    done: ['queued'], failed: ['queued'], skipped: ['queued'], cancelled: ['queued'],
  };
  return (allowed[from] || []).includes(to);
}
function defaultTargetFor(ext, preferred) {
  const targets = targetsFor(ext);
  if (preferred && targets.includes(normalizeExt(preferred))) return normalizeExt(preferred);
  return targets[0] || '';
}

/* Dispatch one in-memory conversion. ZIP creation wraps the original file;
   ZIP extraction is directory-based and handled by extractZip. */
async function convertBuffer(buf, inputName, target, opts = {}) {
  const from = normalizeExt(inputName);
  const { to } = assertConversion(from, target);
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new Error('Input file is empty.');
  if (buf.length > CAPS.maxFileBytes) throw new Error('Input file is too large.');
  if (to === 'zip') {
    return createZipBuffer([{ name: path.basename(String(inputName)), data: buf }]);
  }
  if (kindOf(from) === 'image') return convertImage(buf, from, to, opts);
  const text = decodeText(buf);
  const title = sanitizeBaseName(path.basename(String(inputName)).replace(/\.[^.]+$/, ''));
  return Buffer.from(convertText(text, from, to, { ...opts, title }), 'utf8');
}

module.exports = {
  CAPS, IMAGE_FORMATS, TEXT_FORMATS, ALL_FORMATS, TARGETS,
  normalizeExt, isSupported, targetsFor, kindOf, assertConversion, defaultTargetFor,
  escapeHtml, decodeEntities, parseCsv, serializeCsv, csvToObjects, objectsToCsvRows,
  parseJson, mdToHtml, mdToTxt, txtToMd, txtToHtml, htmlToMd, htmlToTxt,
  convertText, convertImage, sniffImageFormat, createZipBuffer, inspectZip,
  extractZip, planOutput, writeAtomic, sanitizeZipEntryName, sanitizeBaseName, outputFileName, uniqueName,
  BUILTIN_PRESETS, normalizePreset, normalizePresets, DEFAULT_SETTINGS,
  normalizeSettings, normalizeHistory, QUEUE_STATES, canTransition, convertBuffer,
  clampInt,
};
