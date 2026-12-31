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

/* Regression tests from the 2026-12-29 self bug-hunt. Each test names the
   verified bug it guards. */

test('csv __proto__ header is kept as data, not swallowed', () => {
  const json = JSON.parse(core.convertText('__proto__,a\npolluted,1', 'csv', 'json'));
  assert.equal(json[0]['__proto__'], 'polluted');
  assert.equal(json[0].a, '1');
  assert.equal({}.polluted, undefined);
});

test('csv generated header names never collide with real headers', () => {
  const json = JSON.parse(core.convertText('a,a_2,a\n1,2,3', 'csv', 'json'));
  assert.deepEqual(Object.values(json[0]), ['1', '2', '3']);
  assert.equal(Object.keys(json[0]).length, 3);
});

test('json ragged array-of-arrays keeps trailing cells in html/md/csv', () => {
  assert.match(core.convertText('[[1],[2,3,4]]', 'json', 'html'), /<td>4<\/td>/);
  assert.match(core.convertText('[[1],[2,3,4]]', 'json', 'md'), /\| 2 \| 3 \| 4 \|/);
  assert.deepEqual(core.parseCsv(core.convertText('[[1],[2,3,4]]', 'json', 'csv')),
    [['1', '', ''], ['2', '3', '4']]);
  assert.throws(() => core.convertText('[[]]', 'json', 'csv'), /empty/);
});

test('json to csv neutralizes spreadsheet formula injection, keeps numbers', () => {
  const csv = core.convertText(
    '[{"a":"=2+5"},{"a":"@SUM(1)"},{"a":" +cmd"},{"a":"-2+5"},{"a":-5},{"a":"plain"}]',
    'json', 'csv');
  const rows = core.parseCsv(csv);
  assert.equal(rows[1][0], "'=2+5");
  assert.equal(rows[2][0], "'@SUM(1)");
  assert.equal(rows[3][0], "' +cmd");
  assert.equal(rows[4][0], "'-2+5");
  assert.equal(rows[5][0], '-5');
  assert.equal(rows[6][0], 'plain');
});

test('md table escaped pipe stays in one cell', () => {
  const html = core.convertText('| A | B |\n| --- | --- |\n| x\\|y | 2 |', 'md', 'html');
  assert.match(html, /<td>x\|y<\/td><td>2<\/td>/);
});

test('md underscore emphasis does not mangle snake_case identifiers', () => {
  const html = core.convertText('use snake_case_name and _real emphasis_ here', 'md', 'html');
  assert.match(html, /snake_case_name/);
  assert.match(html, /<em>real emphasis<\/em>/);
  assert.match(core.convertText('use snake_case_name', 'md', 'txt'), /snake_case_name/);
});

test('html unclosed script/style text does not leak into output', () => {
  assert.equal(core.convertText('<p>hi</p><script>alert(1)', 'html', 'txt'), 'hi\n');
  const md = core.convertText('<p>hi</p><style>.x{color:red}', 'html', 'md');
  assert.ok(!md.includes('color'));
});

test('html placeholder bytes in source cannot crash html to md', () => {
  const md = core.convertText('<p>a\u00015\u0001b</p>', 'html', 'md');
  assert.match(md, /a5b/);
});

test('html single-quoted href is kept as a markdown link', () => {
  assert.match(core.convertText("<a href='https://example.com'>x</a>", 'html', 'md'),
    /\[x\]\(https:\/\/example\.com\)/);
});

test('image maximum width never enlarges a smaller image', async () => {
  const png = await sharp({ create: { width: 32, height: 24, channels: 4,
    background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png().toBuffer();
  const out = await core.convertImage(png, 'png', 'webp', { width: 1920, height: 1920 });
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 32);
  assert.equal(meta.height, 24);
});

test('animated webp is rejected instead of silently dropping frames', async () => {
  // Two-frame 10x10 animated WebP fixture.
  const anim = Buffer.from(
    'UklGRsQAAABXRUJQVlA4WAoAAAACAAAACQAACQAAQU5JTQYAAAAAAAAAAABBTk1GSgAAAAAAAAAAAAkAAAkAAGQAAAJWUDggMgAAADABAJ0BKgoACgABQCYloAADcAD+8ut///mwP/bz/wR6Af//0uD//pcH//S4P/SkAAAAQU5NRkYAAAAAAAAAAAAJAAAJAABkAAAAVlA4IC4AAAA0AQCdASoKAAoAAAAmJaAAA3AA/vtV4///S4P/+lwf/9Lg/9Lg//rV5Vesq6AA',
    'base64');
  await assert.rejects(core.convertImage(anim, 'webp', 'png'), /Animated/);
});

test('zip with duplicate entry names fails with a clear message', () => {
  // Archive containing a.txt twice (plus a//b.txt and a/b.txt).
  const dup = Buffer.from(
    'UEsDBBQAAAAAAJwDnV1X7nGSBQAAAAUAAAAFAAAAYS50eHRmaXJzdFBLAwQUAAAAAACcA51daREftgYAAAAGAAAABQAAAGEudHh0c2Vjb25kUEsDBBQAAAAAAJwDnV3xR84HBQAAAAUAAAAIAAAAYS8vYi50eHRzbGFzaFBLAwQUAAAAAACcA51d5GiFIQYAAAAGAAAABwAAAGEvYi50eHRub3JtYWxQSwECFAMUAAAAAACcA51dV+5xkgUAAAAFAAAABQAAAAAAAAAAAAAAgAEAAAAAYS50eHRQSwECFAMUAAAAAACcA51daREftgYAAAAGAAAABQAAAAAAAAAAAAAAgAEoAAAAYS50eHRQSwECFAMUAAAAAACcA51d8UfOBwUAAAAFAAAACAAAAAAAAAAAAAAAgAFRAAAAYS8vYi50eHRQSwECFAMUAAAAAACcA51dV+5xkgUAAAAFAAAABQAAAAAAAAAAAAAAgAF8AAAAYS9iLnR4dFBLBQYAAAAABAAEANEAAACnAAAAAAA=',
    'base64');
  assert.throws(() => core.inspectZip(dup), /Corrupt ZIP/);
});

test('zip extraction refuses to follow a symlinked folder outside dest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-convert-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-convert-out-'));
  try {
    fs.symlinkSync(outside, path.join(dir, 'link'));
    const zip = new AdmZip();
    zip.addFile('link/evil.txt', Buffer.from('escaped'));
    await assert.rejects(
      core.extractZip(zip.toBuffer(), dir, { overwrite: true }), /Unsafe path/);
    assert.ok(!fs.existsSync(path.join(outside, 'evil.txt')));
    // A symlinked file target is replaced, never followed, on overwrite.
    const victim = path.join(outside, 'victim.txt');
    fs.writeFileSync(victim, 'original');
    fs.symlinkSync(victim, path.join(dir, 'file.txt'));
    const zip2 = new AdmZip();
    zip2.addFile('file.txt', Buffer.from('new content'));
    await core.extractZip(zip2.toBuffer(), dir, { overwrite: true });
    assert.equal(fs.readFileSync(victim, 'utf8'), 'original');
    assert.equal(fs.readFileSync(path.join(dir, 'file.txt'), 'utf8'), 'new content');
    assert.ok(!fs.lstatSync(path.join(dir, 'file.txt')).isSymbolicLink());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('corrupt zip entry leaves no partial extraction behind', async () => {
  // good.txt (stored) + bad.txt with a flipped data byte (CRC mismatch).
  const partial = Buffer.from(
    'UEsDBBQAAAAAAKEDnV2SToRsBAAAAAQAAAAIAAAAZ29vZC50eHRnb29kUEsDBBQAAAAAAKEDnV1OBWTfCQAAAAkAAAAHAAAAYmFkLnR4dJ1hZGJhZGJhZFBLAQIUAxQAAAAAAKEDnV2SToRsBAAAAAQAAAAIAAAAAAAAAAAAAACAAQAAAABnb29kLnR4dFBLAQIUAxQAAAAAAKEDnV1OBWTfCQAAAAkAAAAHAAAAAAAAAAAAAACAASoAAABiYWQudHh0UEsFBgAAAAACAAIAawAAAFgAAAAAAA==',
    'base64');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-convert-'));
  try {
    await assert.rejects(core.extractZip(partial, dir), /Corrupt ZIP entry/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* Qwen blockers 2026-12-29: overwrite must never destroy a queued source,
   and ZIP overwrite extraction must be all-or-nothing. */

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'arjo-convert-')); }

test('planOutput never clobbers a queued source under any policy', async () => {
  const dir = tmpDir();
  try {
    const queued = path.join(dir, 'chain.md');
    fs.writeFileSync(queued, 'original queued source');
    for (const policy of ['overwrite', 'skip', 'rename']) {
      const plan = await core.planOutput(dir, 'chain.md', policy, [queued]);
      assert.equal(plan.path, path.join(dir, 'chain (2).md'), policy);
      assert.equal(plan.skipped, false, policy);
      assert.equal(plan.protectedRename, true, policy);
    }
    // A protected path that does not exist yet is still avoided.
    const future = path.join(dir, 'later.md');
    const plan2 = await core.planOutput(dir, 'later.md', 'overwrite', [future]);
    assert.equal(plan2.path, path.join(dir, 'later (2).md'));
    // Unprotected existing output still honours overwrite/skip.
    fs.writeFileSync(path.join(dir, 'free.md'), 'old');
    assert.deepEqual(
      await core.planOutput(dir, 'free.md', 'overwrite', [queued]),
      { path: path.join(dir, 'free.md'), skipped: false, existed: true,
        renamed: false, protectedRename: false });
    assert.equal((await core.planOutput(dir, 'free.md', 'skip', [])).skipped, true);
    // Hard-link and symlink aliases of a queued source are protected by inode.
    fs.linkSync(queued, path.join(dir, 'alias.md'));
    assert.equal((await core.planOutput(dir, 'alias.md', 'overwrite', [queued])).path,
      path.join(dir, 'alias (2).md'));
    fs.symlinkSync(queued, path.join(dir, 'link.md'));
    assert.equal((await core.planOutput(dir, 'link.md', 'overwrite', [queued])).path,
      path.join(dir, 'link (2).md'));
    assert.equal(fs.readFileSync(queued, 'utf8'), 'original queued source');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('planOutput counts a broken symlink as existing', async () => {
  const dir = tmpDir();
  try {
    fs.symlinkSync(path.join(dir, 'gone.txt'), path.join(dir, 'out.txt'));
    assert.equal((await core.planOutput(dir, 'out.txt', 'rename', [])).path,
      path.join(dir, 'out (2).txt'));
    assert.equal((await core.planOutput(dir, 'out.txt', 'skip', [])).skipped, true);
    assert.equal((await core.planOutput(dir, 'out.txt', 'overwrite', [])).existed, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('writeAtomic refuses to clobber and preserves mode on overwrite', async () => {
  const dir = tmpDir();
  try {
    const target = path.join(dir, 'out.txt');
    await core.writeAtomic(target, Buffer.from('first'));
    await assert.rejects(core.writeAtomic(target, Buffer.from('second')),
      /already exists/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'first');
    fs.chmodSync(target, 0o600);
    await core.writeAtomic(target, Buffer.from('second'), { overwriteExisting: true });
    assert.equal(fs.readFileSync(target, 'utf8'), 'second');
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(dir), ['out.txt']); // no temp leftovers
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('zip overwrite failure leaves every original byte-for-byte intact', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'ORIGINAL-A');
    fs.mkdirSync(path.join(dir, 'b.txt')); // folder collision on 2nd entry
    const zip = new AdmZip();
    zip.addFile('a.txt', Buffer.from('NEW-A'));
    zip.addFile('b.txt', Buffer.from('NEW-B'));
    await assert.rejects(core.extractZip(zip.toBuffer(), dir, { overwrite: true }),
      /folder with that name/);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'ORIGINAL-A');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'b.txt']); // no temps/backups
    // A file blocking a needed folder also fails before anything is written.
    fs.writeFileSync(path.join(dir, 'sub'), 'blocker');
    const zip2 = new AdmZip();
    zip2.addFile('a.txt', Buffer.from('NEW-A2'));
    zip2.addFile('sub/b.txt', Buffer.from('NEW-B2'));
    await assert.rejects(core.extractZip(zip2.toBuffer(), dir, { overwrite: true }),
      /blocks the folder/);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'ORIGINAL-A');
    // Archive with both a file and a folder of the same name: no writes.
    const zip3 = new AdmZip();
    zip3.addFile('x', Buffer.from('file'));
    zip3.addFile('x/y.txt', Buffer.from('nested'));
    await assert.rejects(core.extractZip(zip3.toBuffer(), dir, { overwrite: true }),
      /both a file and a folder/);
    assert.ok(!fs.existsSync(path.join(dir, 'x')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('zip overwrite commit failure rolls back already-committed files', async () => {
  const dir = tmpDir();
  const fsp = require('fs/promises');
  const realRename = fsp.rename;
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'ORIGINAL-A');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'ORIGINAL-B');
    const zip = new AdmZip();
    zip.addFile('a.txt', Buffer.from('NEW-A'));
    zip.addFile('b.txt', Buffer.from('NEW-B'));
    // Fault injection: the staged rename for b.txt fails mid-commit,
    // after a.txt has already been replaced.
    fsp.rename = async (src, dest) => {
      if (String(src).includes('.part-') && String(dest).endsWith('b.txt')) {
        throw Object.assign(new Error('injected commit failure'), { code: 'EIO' });
      }
      return realRename(src, dest);
    };
    await assert.rejects(core.extractZip(zip.toBuffer(), dir, { overwrite: true }),
      /injected commit failure/);
    fsp.rename = realRename;
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'ORIGINAL-A');
    assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'ORIGINAL-B');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'b.txt']);
  } finally {
    fsp.rename = realRename;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('zip extraction never overwrites a queued source, even by alias', async () => {
  const dir = tmpDir();
  try {
    const queued = path.join(dir, 'queued.txt');
    fs.writeFileSync(queued, 'QUEUED-SOURCE');
    const zip = new AdmZip();
    zip.addFile('queued.txt', Buffer.from('CLOBBER'));
    const written = await core.extractZip(zip.toBuffer(), dir,
      { overwrite: true, protectedPaths: [queued] });
    assert.deepEqual(written, ['queued (2).txt']);
    assert.equal(fs.readFileSync(queued, 'utf8'), 'QUEUED-SOURCE');
    assert.equal(fs.readFileSync(path.join(dir, 'queued (2).txt'), 'utf8'), 'CLOBBER');
    // Hard-link alias: entry name differs, inode is the queued source.
    fs.linkSync(queued, path.join(dir, 'alias.txt'));
    const zip2 = new AdmZip();
    zip2.addFile('alias.txt', Buffer.from('CLOBBER2'));
    const written2 = await core.extractZip(zip2.toBuffer(), dir,
      { overwrite: true, protectedPaths: [queued] });
    assert.deepEqual(written2, ['alias (2).txt']);
    assert.equal(fs.readFileSync(queued, 'utf8'), 'QUEUED-SOURCE');
    assert.equal(fs.readFileSync(path.join(dir, 'alias.txt'), 'utf8'), 'QUEUED-SOURCE');
    // Unprotected hard link: replacing one name leaves the other intact.
    const other = path.join(dir, 'other.txt');
    fs.writeFileSync(other, 'SHARED');
    fs.linkSync(other, path.join(dir, 'shared.txt'));
    const zip3 = new AdmZip();
    zip3.addFile('shared.txt', Buffer.from('REPLACED'));
    await core.extractZip(zip3.toBuffer(), dir, { overwrite: true });
    assert.equal(fs.readFileSync(other, 'utf8'), 'SHARED');
    assert.equal(fs.readFileSync(path.join(dir, 'shared.txt'), 'utf8'), 'REPLACED');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('zip extraction renames around a broken symlink instead of failing partway', async () => {
  const dir = tmpDir();
  try {
    fs.symlinkSync(path.join(dir, 'gone.txt'), path.join(dir, 'a.txt'));
    const zip = new AdmZip();
    zip.addFile('a.txt', Buffer.from('NEW-A'));
    zip.addFile('b.txt', Buffer.from('NEW-B'));
    const written = await core.extractZip(zip.toBuffer(), dir);
    assert.deepEqual(written, ['a (2).txt', 'b.txt']);
    assert.ok(fs.lstatSync(path.join(dir, 'a.txt')).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(dir, 'a (2).txt'), 'utf8'), 'NEW-A');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
