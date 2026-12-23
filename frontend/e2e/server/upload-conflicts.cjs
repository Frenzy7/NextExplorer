/**
 * Uploading over names that are already taken, in a real browser against the
 * real server: every button, then what is on the disk and in the history.
 *
 *   node frontend/e2e/server/upload-conflicts.cjs <label> <port> <workDir> <cacheDir> <chunked>
 *
 * Needs the built interface in backend/src/public.
 */
const { chromium } = require('playwright-core');
const fs = require('fs'),
  path = require('path'),
  { spawn } = require('child_process'),
  assert = require('assert');
const [label, port, workDir, cache, chunked] = process.argv.slice(2);
const root = path.join(workDir, 'e2e-' + label);
fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(cache, { recursive: true, force: true });
const vol = root + '/mnt/Docs',
  src = root + '/src';
for (const d of [vol, src + '/one', src + '/Trip/sub', root + '/config', cache, vol + '/Trip'])
  fs.mkdirSync(d, { recursive: true });
const w = fs.writeFileSync,
  r = (p) => fs.readFileSync(path.join(vol, p), 'utf8');
w(vol + '/a.txt', 'old a');
w(vol + '/b.txt', 'old b');
w(vol + '/c.txt', 'old c');
w(vol + '/Trip/x.txt', 'old x');
w(vol + '/Trip/stay.txt', 'stay');
for (const n of 'abcd') w(`${src}/one/${n}.txt`, 'new ' + n);
w(src + '/Trip/x.txt', 'new x');
w(src + '/Trip/sub/y.txt', 'new y');
const server = spawn(process.execPath, ['src/server.js'], {
  cwd: path.join(__dirname, '../../../backend'),
  stdio: ['ignore', fs.openSync(root + '/server.log', 'w'), 'inherit'],
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: port,
    VOLUME_ROOT: root + '/mnt',
    CONFIG_DIR: root + '/config',
    CACHE_DIR: cache,
    AUTH_MODE: 'disabled',
    PUBLIC_URL: `http://127.0.0.1:${port}`,
    UPLOAD_CHUNKED_ENABLED: chunked,
  },
});
const list = (d = '') =>
  fs
    .readdirSync(path.join(vol, d))
    .filter((n) => !n.startsWith('.'))
    .sort();
const until = async (f, what) => {
  for (let i = 0; i < 150; i++) {
    if (f()) return;
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('timeout: ' + what + ' ' + JSON.stringify([list(), list('Trip')]));
};
(async () => {
  let browser;
  try {
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) break;
      } catch {
        /* not listening yet */
      }
      if (i > 200) throw new Error('server');
      await new Promise((x) => setTimeout(x, 100));
    }
    browser = await chromium.launch({ args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const sent = [];
    page.on('request', (q) => {
      if (/\/api\/upload/.test(q.url()) && !/finaliz/.test(q.url()))
        sent.push(q.method() + ' ' + new URL(q.url()).pathname.replace(/tus\/.+/, 'tus/ID'));
    });
    await page.goto(`http://127.0.0.1:${port}/browse/Docs`);
    const upload = async (item, files) => {
      await page
        .getByRole('button', { name: /new|create/i })
        .first()
        .click();
      const [fc] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.getByText(item, { exact: false }).first().click(),
      ]);
      await fc.setFiles(files);
    };
    const dlg = page.getByRole('dialog'),
      btn = (n) => page.locator(`[data-test="${n}"]`);
    // A button whose colour class does not exist is white on white: it works,
    // and nobody can see it.
    const isVisible = async (name) => {
      const [text, background] = await btn(name).evaluate((el) => {
        const style = el.ownerDocument.defaultView.getComputedStyle(el);
        return [style.color, style.backgroundColor];
      });
      assert(!/, 0\)$|transparent/.test(background), `${name} has no background`);
      assert.notEqual(text, background);
    };
    const F = (...n) => n.map((x) => `${src}/one/${x}.txt`);
    await upload(/upload file/i, F('a', 'b', 'c', 'd'));
    await dlg.waitFor();
    assert.match(await dlg.textContent(), /a\.txt/);
    await page.screenshot({ path: root + '/file.png' });
    await isVisible('replace');
    assert(
      !sent.some((s) => /POST \/api\/upload(\/tus)?$/.test(s)),
      'nothing sent before the answer'
    );
    await btn('replace').click();
    await page.getByText(/b\.txt” is/).waitFor();
    await btn('skip').click();
    await page.getByText(/c\.txt” is/).waitFor();
    await btn('keep-both').click();
    await until(
      () => list().includes('d.txt') && list().includes('c (1).txt') && r('a.txt') === 'new a',
      'files'
    );
    assert.deepEqual(
      [r('a.txt'), r('b.txt'), r('c.txt'), r('c (1).txt'), r('d.txt')],
      ['new a', 'old b', 'old c', 'new c', 'new d']
    );
    console.log(label, 'files: replace/skip/keep both OK');
    await page.waitForTimeout(800);
    await upload(/upload folder/i, src + '/Trip');
    await dlg.waitFor();
    await page.screenshot({ path: root + '/folder.png' });
    await isVisible('merge');
    await btn('merge').click();
    await page.getByText(/Trip\/x\.txt” is/).waitFor();
    await btn('replace').click();
    await until(
      () => fs.existsSync(vol + '/Trip/sub/y.txt') && r('Trip/x.txt') === 'new x',
      'merge'
    );
    assert.deepEqual(
      [list('Trip'), r('Trip/stay.txt'), list().includes('Trip (1)')],
      [['stay.txt', 'sub', 'x.txt'], 'stay', false]
    );
    console.log(label, 'folder merge OK');
    await page.waitForTimeout(800);
    await upload(/upload folder/i, src + '/Trip');
    await dlg.waitFor();
    await btn('keep-both').click();
    await until(
      () => fs.existsSync(vol + '/Trip (1)/sub/y.txt') && fs.existsSync(vol + '/Trip (1)/x.txt'),
      'keep folder'
    );
    await page.waitForTimeout(800);
    await upload(/upload file/i, F('a', 'b'));
    await dlg.waitFor();
    await btn('cancel').click();
    await page.waitForTimeout(1000);
    assert.equal(r('b.txt'), 'old b');
    await upload(/upload file/i, F('b', 'c'));
    await dlg.waitFor();
    await btn('apply-to-all').check();
    await btn('replace').click();
    await until(() => r('b.txt') === 'new b' && r('c.txt') === 'new c', 'all');
    console.log(label, 'folder keep both, cancel, replace all OK');
    // One answer for a selection: only what matches the rule is sent.
    const sets = { same: ['12345', '12345'], big: ['12', '12345'], small: ['12345', '12'] };
    const rules = {
      differentSize: ['big', 'small'],
      bigger: ['big'],
      smaller: ['small'],
      newer: ['big', 'same', 'small'],
      differentSizeOrNewer: ['big', 'small'],
    };
    for (const [rule, replaced] of Object.entries(rules)) {
      const names = Object.keys(sets).map((name) => `${rule}-${name}.txt`);
      const day = 86400;
      const now = Date.now() / 1000;
      fs.mkdirSync(`${src}/rules`, { recursive: true });
      Object.values(sets).forEach(([before, after], i) => {
        fs.writeFileSync(`${vol}/${names[i]}`, before);
        fs.writeFileSync(`${src}/rules/${names[i]}`, after.replace('1', 'N'));
        // For "newer" the uploads are a day newer, for the others a day older.
        const age = rule === 'newer' ? 2 * day : 0;
        fs.utimesSync(`${vol}/${names[i]}`, now - age, now - age);
        fs.utimesSync(`${src}/rules/${names[i]}`, now - day, now - day);
      });
      await page.waitForTimeout(500);
      await upload(
        /upload file/i,
        names.map((name) => `${src}/rules/${name}`)
      );
      await dlg.waitFor();
      await btn('replace-rule').selectOption(rule);
      assert(await btn('apply-to-all').isChecked(), 'a rule covers the rest');
      if (rule === 'differentSizeOrNewer') await page.screenshot({ path: root + '/rule.png' });
      await btn('replace').click();
      const isNew = () =>
        Object.keys(sets)
          .filter((name) => r(`${rule}-${name}.txt`).includes('N'))
          .sort();
      await until(() => isNew().length >= replaced.length, rule);
      await page.waitForTimeout(500);
      assert.deepEqual(isNew(), replaced, rule);
      assert(!list().some((name) => name.startsWith(rule) && name.includes('(1)')), rule);
    }
    console.log(label, 'replace rules OK:', Object.keys(rules).join(', '));
    const Db = require('better-sqlite3');
    const db = new Db(root + '/config/app.db', { readonly: true });
    const kept = db
      .prepare("select id from file_versions where state='kept' and source is not null")
      .all()
      .map(({ id }) => {
        const f = require('child_process')
          .execSync(`find ${root}/mnt -name ${id}`)
          .toString()
          .trim();
        return fs.readFileSync(f, 'utf8');
      })
      .sort();
    assert.deepEqual(
      kept.filter((text) => text.startsWith('old')),
      ['old a', 'old b', 'old c', 'old x']
    );
    console.log(label, 'old contents kept as versions:', kept.join(', '));
    assert.deepEqual(
      fs.readdirSync(vol).filter((n) => /uploading|tmp$/.test(n)),
      []
    );
    assert.deepEqual(errors, []);
    console.log(label, 'PASS; requests used:', [...new Set(sent)].join(' | '));
  } catch (e) {
    console.log(label, 'FAIL', e.stack);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    server.kill();
  }
})();
