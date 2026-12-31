import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const core = require('../core.js');
const sharp = require('sharp');
const AdmZip = require('adm-zip');

async function makeImage(format, w = 64, h = 48) {
  const raw = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    raw[i * 4] = 200; raw[i * 4 + 1] = 30; raw[i * 4 + 2] = 60; raw[i * 4 + 3] = 128;
  }
  const img = sharp(raw, { raw: { width: w, height: h, channels: 4 } });
  if (format === 'png') return img.png().toBuffer();
  if (format === 'jpg') return img.jpeg().toBuffer();
  return img.webp().toBuffer();
}

/* ---------- matrix honesty ---------- */
test('conversion matrix contains only implemented targets', () => {
  assert.deepEqual(core.targetsFor('png'), ['jpg', 'webp', 'zip']);
  assert.deepEqual(core.targetsFor('jpeg'), ['png', 'webp', 'zip']);
  assert.deepEqual(core.targetsFor('zip'), ['extract']);
  assert.equal(core.isSupported('pdf'), false);
  assert.equal(core.isSupported('mp4'), false);
  assert.equal(core.isSupported('docx'), false);
  for (const [from, list] of Object.entries(core.TARGETS)) {
    assert.ok(!list.includes(from), `same-format listed for ${from}`);
  }
});
test('unsupported and same-format conversions are rejected', async () => {
  assert.throws(() => core.assertConversion('png', 'png'), /not supported/);
  assert.throws(() => core.assertConversion('md', 'json'), /not supported/);
  assert.throws(() => core.assertConversion('pdf', 'txt'), /Unsupported input/);
  await assert.rejects(core.convertBuffer(Buffer.from('x'), 'a.pdf', 'txt'), /Unsupported/);
  await assert.rejects(core.convertBuffer(Buffer.alloc(0), 'a.txt', 'md'), /empty/);
});

/* ---------- markdown / html / text ---------- */
test('md to html: headings, emphasis, links, lists, code, table', () => {
  const html = core.convertText(
    '# Title\n\nSome **bold** and *italic* and `code` and [site](https://example.com).\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n```\n<x>\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n',
    'md', 'html');
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com">site<\/a>/);
  assert.match(html, /<li>one<\/li>/);
  assert.match(html, /<ol>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /&lt;x&gt;/);
  assert.match(html, /<th>A<\/th>/);
  assert.match(html, /<td>2<\/td>/);
});
test('md to html escapes raw HTML and dangerous links', () => {
  const html = core.convertText('Hi <script>alert(1)</script> [x](javascript:alert(1))', 'md', 'html');
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('javascript:'));
  assert.match(html, /&lt;script&gt;/);
});
test('md to txt strips markup but keeps content', () => {
  const txt = core.convertText('# Head\n\n**Bold** [link](https://e.com)\n\n- item\n', 'md', 'txt');
  assert.match(txt, /^Head/m);
  assert.match(txt, /Bold link/);
  assert.match(txt, /- item/);
  assert.ok(!txt.includes('**'));
});
test('txt to md and html escape content', () => {
  assert.equal(core.convertText('One\n\nTwo', 'txt', 'md'), 'One\n\nTwo\n');
  const html = core.convertText('a < b & c\nline2', 'txt', 'html');
  assert.match(html, /a &lt; b &amp; c<br>/);
  assert.throws(() => core.convertText('   ', 'txt', 'md'), /empty/);
});
test('html to md: structure, table, entities, script removal', () => {
  const md = core.convertText(
    '<html><head><title>T</title><style>x{}</style></head><body><h2>Head</h2>' +
    '<p>Some <strong>bold</strong> &amp; <a href="https://example.com">link</a></p>' +
    '<ul><li>one</li><li>two</li></ul>' +
    '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>x|y</td></tr></table>' +
    '<script>alert(1)</script></body></html>', 'html', 'md');
  assert.match(md, /## Head/);
  assert.match(md, /\*\*bold\*\*/);
  assert.match(md, /\[link\]\(https:\/\/example\.com\)/);
  assert.match(md, /- one/);
  assert.match(md, /\| A \| B \|/);
  assert.match(md, /x\\\|y/);
  assert.ok(!md.includes('alert'));
  assert.ok(!md.includes('<'));
});
test('html to txt removes tags and scripts', () => {
  const txt = core.convertText('<p>Hello<br>world</p><script>evil()</script><p>Next &lt;tag&gt;</p>', 'html', 'txt');
  assert.match(txt, /Hello\nworld/);
  assert.match(txt, /Next <tag>/);
  assert.ok(!txt.includes('evil'));
  assert.throws(() => core.convertText('<script>only()</script>', 'html', 'txt'), /no readable text/);
});
test('md to html to md round trip keeps headings and emphasis', () => {
  const html = core.convertText('# Title\n\nSome **bold** text.\n', 'md', 'html');
  const md = core.convertText(html, 'html', 'md');
  assert.match(md, /# Title/);
  assert.match(md, /\*\*bold\*\*/);
});

/* ---------- JSON / CSV ---------- */
test('json to csv from array of objects, union of keys', () => {
  const csv = core.convertText('[{"a":1,"b":"x,y"},{"a":2,"c":true}]', 'json', 'csv');
  const rows = core.parseCsv(csv);
  assert.deepEqual(rows[0], ['a', 'b', 'c']);
  assert.deepEqual(rows[1], ['1', 'x,y', '']);
  assert.deepEqual(rows[2], ['2', '', 'true']);
});
test('json to csv from array of arrays and single object', () => {
  assert.deepEqual(core.parseCsv(core.convertText('[["a","b"],[1,2]]', 'json', 'csv')),
    [['a', 'b'], ['1', '2']]);
  assert.deepEqual(core.parseCsv(core.convertText('{"a":1}', 'json', 'csv')),
    [['key', 'value'], ['a', '1']]);
});
test('json to csv rejects nested, empty and scalar input', () => {
  assert.throws(() => core.convertText('[{"a":{"b":1}}]', 'json', 'csv'), /Nested/);
  assert.throws(() => core.convertText('[]', 'json', 'csv'), /empty/);
  assert.throws(() => core.convertText('42', 'json', 'csv'), /array of objects/);
  assert.throws(() => core.convertText('{bad json', 'json', 'csv'), /Corrupt JSON/);
});
test('json to txt, html and md', () => {
  assert.match(core.convertText('{"a":1}', 'json', 'txt'), /"a": 1/);
  assert.match(core.convertText('[{"a":"<x>"}]', 'json', 'html'), /&lt;x&gt;/);
  assert.match(core.convertText('[{"a":1}]', 'json', 'md'), /\| a \|/);
  // Non-tabular JSON falls back to a code block / pre, never fake table.
  assert.match(core.convertText('{"a":{"b":1}}', 'json', 'md'), /```json/);
  assert.match(core.convertText('{"a":{"b":1}}', 'json', 'html'), /<pre>/);
});
test('csv to json with quoting, embedded commas and newlines', () => {
  const json = JSON.parse(core.convertText(
    'name,note\r\n"Ann, A","line1\nline2 ""quoted"""\r\nBob,plain\r\n', 'csv', 'json'));
  assert.deepEqual(json, [
    { name: 'Ann, A', note: 'line1\nline2 "quoted"' },
    { name: 'Bob', note: 'plain' },
  ]);
});
test('csv delimiter detection: semicolon and tab', () => {
  assert.deepEqual(JSON.parse(core.convertText('a;b\n1;2', 'csv', 'json')), [{ a: '1', b: '2' }]);
  assert.deepEqual(JSON.parse(core.convertText('a\tb\n1\t2', 'csv', 'json')), [{ a: '1', b: '2' }]);
  assert.deepEqual(JSON.parse(core.convertText('a;b\n1;2', 'csv', 'json', { delimiter: ';' })),
    [{ a: '1', b: '2' }]);
});
test('csv duplicate and empty headers are disambiguated', () => {
  const json = JSON.parse(core.convertText('a,a,\n1,2,3', 'csv', 'json'));
  assert.deepEqual(Object.keys(json[0]), ['a', 'a_2', 'column_3']);
});
test('csv inferTypes is opt-in and lossless by default', () => {
  const src = 'n,b,s,e\n42,true,007,\n';
  assert.deepEqual(JSON.parse(core.convertText(src, 'csv', 'json')),
    [{ n: '42', b: 'true', s: '007', e: '' }]);
  assert.deepEqual(JSON.parse(core.convertText(src, 'csv', 'json', { inferTypes: true })),
    [{ n: 42, b: true, s: '007', e: null }]);
});
test('csv to html, md and txt escape content', () => {
  const src = 'a,b\n<x>,y|z\n';
  assert.match(core.convertText(src, 'csv', 'html'), /&lt;x&gt;/);
  assert.match(core.convertText(src, 'csv', 'md'), /y\\\|z/);
  assert.equal(core.convertText(src, 'csv', 'txt'), 'a\tb\n<x>\ty|z\n');
});
test('csv to json to csv round trip', () => {
  const src = 'a,b\r\n1,"x,y"\r\n2,z\r\n';
  const back = core.convertText(core.convertText(src, 'csv', 'json'), 'json', 'csv');
  assert.deepEqual(core.parseCsv(back), core.parseCsv(src));
});
test('corrupt csv is rejected', () => {
  assert.throws(() => core.parseCsv('a,b\n"unterminated'), /unterminated/);
  assert.throws(() => core.parseCsv(''), /empty/);
  assert.throws(() => core.convertText('', 'csv', 'json'), /empty/);
});
test('csv caps: columns, rows, cell size', () => {
  const manyCols = Array.from({ length: core.CAPS.maxCsvCols + 1 }, (_, i) => 'c' + i).join(',');
  assert.throws(() => core.parseCsv(manyCols), /too many columns/);
  const manyRows = 'a\n' + '1\n'.repeat(core.CAPS.maxCsvRows + 1);
  assert.throws(() => core.parseCsv(manyRows), /too many rows/);
  assert.throws(() => core.parseCsv('a\n' + 'x'.repeat(core.CAPS.maxCsvCellChars + 1)), /too large/);
});
test('json depth cap', () => {
  let deep = '1';
  for (let i = 0; i < core.CAPS.maxJsonDepth + 5; i++) deep = `{"a":${deep}}`;
  assert.throws(() => core.parseJson(deep), /too deeply/);
});
test('binary or oversized text input is rejected', async () => {
  await assert.rejects(core.convertBuffer(Buffer.from([0x41, 0x00, 0x42]), 'a.txt', 'md'), /binary/);
  const big = Buffer.alloc(core.CAPS.maxTextBytes + 1, 0x61);
  await assert.rejects(core.convertBuffer(big, 'a.txt', 'md'), /too large/);
});

/* ---------- images ---------- */
test('image conversions png/jpg/webp all directions produce valid output', async () => {
  for (const from of ['png', 'jpg', 'webp']) {
    const src = await makeImage(from);
    assert.equal(core.sniffImageFormat(src), from);
    for (const to of ['png', 'jpg', 'webp'].filter(t => t !== from)) {
      const out = await core.convertImage(src, from, to, { quality: 80 });
      assert.equal(core.sniffImageFormat(out), to, `${from}->${to}`);
      const meta = await sharp(out).metadata();
      assert.equal(meta.width, 64);
      assert.equal(meta.height, 48);
    }
  }
});
test('image resize keeps aspect inside bounds', async () => {
  const src = await makeImage('png', 200, 100);
  const out = await core.convertImage(src, 'png', 'webp', { width: 50 });
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 50);
  assert.equal(meta.height, 25);
});
test('corrupt and mislabelled images are rejected', async () => {
  await assert.rejects(core.convertImage(Buffer.from('not an image'), 'png', 'jpg'), /not a valid/);
  const png = await makeImage('png');
  await assert.rejects(core.convertImage(png, 'jpg', 'webp'), /content is PNG/);
  const truncated = png.subarray(0, 40);
  await assert.rejects(core.convertImage(truncated, 'png', 'jpg'), /Corrupt|not a valid/);
  await assert.rejects(core.convertImage(Buffer.alloc(0), 'png', 'jpg'), /empty/);
});

/* ---------- ZIP ---------- */
test('zip create and extract round trip with nested paths', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-convert-'));
  try {
    const buf = core.createZipBuffer([
      { name: 'a.txt', data: Buffer.from('hello') },
      { name: 'sub/b.md', data: Buffer.from('# Hi') },
      { name: 'a.txt', data: Buffer.from('second') },
    ]);
    assert.equal(core.inspectZip(buf).list.length, 3);
    const written = await core.extractZip(buf, dir);
    assert.equal(written.length, 3);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hello');
    assert.equal(fs.readFileSync(path.join(dir, 'a (2).txt'), 'utf8'), 'second');
    assert.equal(fs.readFileSync(path.join(dir, 'sub/b.md'), 'utf8'), '# Hi');
    // Extracting again renames instead of overwriting.
    const again = await core.extractZip(buf, dir);
    assert.ok(again.some(n => n.includes('(2)') || n.includes('(3)')));
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hello');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('zip extraction never writes outside the destination (zip slip)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-convert-'));
  try {
    const zip = new AdmZip();
    zip.addFile('../evil.txt', Buffer.from('evil'));
    zip.addFile('/abs.txt', Buffer.from('abs'));
    const buf = zip.toBuffer();
    let threw = false;
    try { await core.extractZip(buf, dir); } catch { threw = true; }
    assert.ok(!fs.existsSync(path.join(path.dirname(dir), 'evil.txt')));
    assert.ok(!fs.existsSync('/abs.txt'));
    if (!threw) {
      // If entries were sanitized instead of rejected, they must be inside dir.
      for (const name of fs.readdirSync(dir)) assert.ok(!name.includes('..'));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('corrupt, empty and bomb-like zips are rejected', async () => {
  assert.throws(() => core.inspectZip(Buffer.from('PK garbage garbage')), /Corrupt|not a valid/);
  assert.throws(() => core.inspectZip(Buffer.from('hello')), /not a valid ZIP/);
  const empty = new AdmZip().toBuffer();
  assert.throws(() => core.inspectZip(empty), /no files/);
  const bomb = new AdmZip();
  bomb.addFile('zeros.bin', Buffer.alloc(30 * 1024 * 1024, 0));
  assert.throws(() => core.inspectZip(bomb.toBuffer()), /suspiciously|too much|too large/);
  assert.throws(() => core.createZipBuffer([]), /Nothing/);
  assert.throws(() => core.createZipBuffer([{ name: '../x', data: Buffer.from('y') }]), /Unsafe/);
});
test('convertBuffer wraps any supported file into a zip', async () => {
  const out = await core.convertBuffer(Buffer.from('# Hi'), 'notes.md', 'zip');
  const info = core.inspectZip(out);
  assert.deepEqual(info.list.map(e => e.name), ['notes.md']);
});

/* ---------- names, settings, presets, history, queue ---------- */
test('output names are sanitized', () => {
  assert.equal(core.outputFileName('photo.jpeg', 'png'), 'photo.png');
  assert.equal(core.outputFileName('../../etc/passwd.txt', 'md'), 'passwd.md');
  assert.equal(core.outputFileName('a/b\\c:d.txt', 'html'), 'b_c_d.html');
  assert.equal(core.outputFileName('.hidden.txt', 'md'), 'hidden.md');
  assert.equal(core.sanitizeBaseName(''), 'converted');
  const used = new Set();
  assert.equal(core.uniqueName(used, 'a.txt'), 'a.txt');
  assert.equal(core.uniqueName(used, 'a.txt'), 'a (2).txt');
  assert.equal(core.uniqueName(used, 'a.txt'), 'a (3).txt');
});
test('settings normalization rejects hostile values', () => {
  const s = core.normalizeSettings({
    quality: 9999, width: -5, height: 'x', overwrite: 'destroy',
    delimiter: '|', inferTypes: 'yes', outputDir: 'relative/path',
  });
  assert.deepEqual(s, { quality: 100, width: 0, height: 0, overwrite: 'rename',
    delimiter: 'auto', inferTypes: false, outputDir: '' });
  assert.equal(core.normalizeSettings(null).quality, 85);
  assert.equal(core.normalizeSettings({ outputDir: '/tmp/out' }).outputDir, '/tmp/out');
});
test('presets: built-ins always present, custom validated and capped', () => {
  const presets = core.normalizePresets([
    { id: 'mine', name: 'Mine', target: 'webp', quality: 50, width: 800 },
    { id: 'bad', name: '', target: 'webp' },
    { id: 'bad2', name: 'Nope', target: 'pdf' },
    { id: 'web-images', name: 'Hijack', target: 'jpg' },
    'garbage', null,
  ]);
  assert.ok(presets.some(p => p.id === 'web-images' && p.builtin));
  assert.ok(presets.some(p => p.id === 'mine' && !p.builtin));
  assert.ok(!presets.some(p => p.name === 'Hijack' || p.name === 'Nope'));
  const many = core.normalizePresets(Array.from({ length: 100 },
    (_, i) => ({ id: 'p' + i, name: 'P' + i, target: 'txt' })));
  assert.ok(many.length <= core.CAPS.maxPresets);
});
test('history normalization drops invalid entries and caps length', () => {
  const h = core.normalizeHistory([
    { name: 'a.png', from: 'png', to: 'jpg', ok: true, at: 1 },
    { name: 'b.pdf', from: 'pdf', to: 'txt', ok: true },
    { from: 'png', to: 'jpg' },
    'junk',
    ...Array.from({ length: 300 }, (_, i) =>
      ({ name: 'f' + i + '.txt', from: 'txt', to: 'md', ok: true })),
  ]);
  assert.equal(h.length, core.CAPS.maxHistoryItems);
  assert.equal(h[0].name, 'a.png');
});
test('queue state transitions are guarded', () => {
  assert.ok(core.canTransition('queued', 'running'));
  assert.ok(core.canTransition('running', 'done'));
  assert.ok(core.canTransition('failed', 'queued'));
  assert.ok(!core.canTransition('done', 'running'));
  assert.ok(!core.canTransition('queued', 'done'));
  assert.equal(core.defaultTargetFor('png', 'webp'), 'webp');
  assert.equal(core.defaultTargetFor('png', 'json'), 'jpg');
  assert.equal(core.defaultTargetFor('pdf'), '');
});
