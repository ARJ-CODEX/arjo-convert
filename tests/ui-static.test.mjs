import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const core = createRequire(import.meta.url)('../core.js');

test('no forbidden byline text anywhere in app or docs', () => {
  for (const f of ['index.html', 'app.js', 'guide.js', 'main.js', 'core.js',
    'README.md', 'GUIDE.md', 'package.json', 'RELEASE_NOTES.md']) {
    assert.ok(!/By A\.R\.J/.test(read(f)), f);
  }
});
test('links in menu and fixed footer with copyright, no year', () => {
  const html = read('index.html');
  assert.equal((html.match(/href="https:\/\/github\.com\/ARJ-CODEX"/g) || []).length, 2);
  assert.equal((html.match(/href="https:\/\/arj-apps\.pages\.dev"/g) || []).length, 2);
  assert.equal((html.match(/href="https:\/\/arj-donate\.pages\.dev"/g) || []).length, 2);
  assert.equal((html.match(/© A\.R\.J/g) || []).length, 2);
  assert.ok(!/©\s*\d{4}/.test(html));
  assert.match(html, /class="app-footer"/);
  assert.match(read('style.css'), /\.app-footer\s*\{[^}]*position:\s*fixed/);
  assert.match(read('style.css'), /padding:[^;]*var\(--footer-h\)/);
});
test('strict CSP, offline, no inline styles or scripts', () => {
  const html = read('index.html');
  assert.match(html, /connect-src 'none'/);
  assert.ok(!/\sstyle=/.test(html));
  assert.ok(!/<script>(?![^<]*src)/.test(html.replace(/<script src=[^>]+><\/script>/g, '')));
  const main = read('main.js');
  assert.match(main, /contextIsolation: true/);
  assert.match(main, /nodeIntegration: false/);
  assert.match(main, /sandbox: true/);
});
test('advertised formats match the implemented matrix', () => {
  const readme = read('README.md');
  for (const from of Object.keys(core.TARGETS)) {
    assert.ok(readme.toLowerCase().includes(from === 'md' ? 'markdown' : from === 'txt' ? 'plain text' : from), from);
  }
  for (const fake of ['PDF', 'DOCX', 'MP4', 'MP3', 'GIF', 'SVG', 'RAR', '7z']) {
    assert.ok(!new RegExp(`\\b${fake}\\b`).test(readme), `README advertises ${fake}`);
    assert.ok(!new RegExp(`\\b${fake}\\b`).test(read('index.html')), `UI advertises ${fake}`);
  }
});
test('license, guide and contributor files exist and agree', () => {
  assert.match(read('LICENSE'), /A\.R\.J Proprietary License/);
  assert.match(read('LICENSE'), /All rights reserved/);
  for (const f of ['README.md', 'GUIDE.md', 'guide.js']) {
    assert.match(read(f), /opt in/i, f);
  }
  assert.ok(fs.existsSync(path.join(root, 'CONTRIBUTING.md')));
  assert.ok(fs.existsSync(path.join(root, 'CONTRIBUTORS.md')));
});
test('icon files exist, are PNG, and contain no white pixels', async () => {
  const sharp = createRequire(import.meta.url)('sharp');
  for (const f of ['icon-192.png', 'icon-512.png', 'icon-1024.png']) {
    const buf = fs.readFileSync(path.join(root, f));
    assert.equal(core.sniffImageFormat(buf), 'png', f);
    const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    let white = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      const a = info.channels === 4 ? data[i + 3] : 255;
      if (a > 10 && data[i] > 240 && data[i + 1] > 240 && data[i + 2] > 240) white++;
    }
    assert.equal(white, 0, `${f} has ${white} near-white pixels`);
  }
});
test('package metadata: English, A.R.J author, linux targets', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.author, 'A.R.J');
  assert.equal(pkg.version, '1.0.0');
  const targets = pkg.build.linux.target.map(t => t.target);
  assert.deepEqual(targets, ['AppImage', 'deb']);
  assert.ok(pkg.dependencies.sharp);
  assert.ok(pkg.dependencies['adm-zip']);
});
