import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const binDir = process.env.PATH.split(delimiter).find((entry) => existsSync(join(entry, 'playwright')));
assert.ok(binDir, 'Playwright must be provided by the npm exec environment');
const playwrightCli = realpathSync(join(binDir, 'playwright'));
const playwrightPackage = dirname(playwrightCli);
const { chromium } = await import(pathToFileURL(join(playwrightPackage, 'index.mjs')).href);

const port = 4173;
const baseUrl = `http://127.0.0.1:${port}`;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const server = spawn(npm, ['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  stdio: 'ignore',
  env: { ...process.env, CI: 'true' },
});

let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error('Vite preview exited before becoming ready');
    try {
      const response = await fetch(baseUrl);
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.ok(ready, 'Vite preview did not become ready within 60 seconds');

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ user: { id: 'e2e-owner', email: 'owner@example.test', displayName: 'Test Owner', role: 'owner' } }),
      });
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Test fixture: unavailable' }) });
  });
  await page.route('**/healthz', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'ok', backend: 'online' }),
  }));

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /open personal profile and account dashboard/i }).waitFor({ timeout: 25000 });
  assert.match(await page.title(), /AAKSH AI AUTOPILOT/i, 'App document title should be present');

  // Profile and mobile module navigation are real browser interactions, with
  // authentication isolated to a synthetic in-memory test fixture.
  await page.getByRole('button', { name: /open personal profile and account dashboard/i }).click();
  await page.getByRole('heading', { name: 'My Profile' }).waitFor();
  assert.ok((await page.getByText('Test Owner').count()) > 0, 'Profile should display the mocked session user');

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(mobileOverflow, false, '390px viewport must not have horizontal overflow');

  await page.getByRole('button', { name: /back to home/i }).click();
  await page.getByRole('button', { name: /open all apps and modules/i }).click();
  await page.getByRole('dialog', { name: /all apps and modules/i }).waitFor();
  await page.getByRole('button', { name: /close all apps/i }).click();

  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `${width}px viewport must not have horizontal overflow`);
  }

  const pwa = await page.evaluate(async () => {
    const response = await fetch('/manifest.json');
    return { status: response.status, manifest: await response.json() };
  });
  assert.equal(pwa.status, 200, 'PWA manifest must be served');
  assert.equal(pwa.manifest.display, 'standalone', 'PWA must request standalone display');
  assert.ok(pwa.manifest.icons.some((icon) => icon.sizes === '192x192'), '192px app icon must be declared');
  assert.ok(pwa.manifest.icons.some((icon) => icon.sizes === '512x512'), '512px app icon must be declared');

  // Validate the icon URLs declared by the current manifest instead of
  // requiring removed legacy PNG paths. Android launcher assets are SVG;
  // iOS has a dedicated 180x180 PNG touch icon.
  for (const icon of pwa.manifest.icons) {
    const response = await page.request.get(baseUrl + icon.src);
    assert.equal(response.status(), 200, `${icon.src} must be available to the browser`);
    const contentType = response.headers()['content-type'] || '';
    assert.match(contentType, new RegExp(icon.type.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&'), 'i'), `${icon.src} must use its declared MIME type`);
    if (icon.type === 'image/svg+xml') {
      const svg = await response.text();
      assert.match(svg, /<svg[\\s>]/i, `${icon.src} must contain valid SVG markup`);
      assert.match(svg, /#1d4ed8|#2563eb/i, `${icon.src} must use the royal-blue brand palette`);
    }
  }
  const appleTouchIcon = await page.request.get(baseUrl + '/apple-touch-icon.png');
  assert.equal(appleTouchIcon.status(), 200, 'iOS Apple touch icon must be available');
  assert.match(appleTouchIcon.headers()['content-type'] || '', /image\\/png/i, 'iOS touch icon must be served as PNG');
  const appleBytes = await appleTouchIcon.body();
  assert.equal(appleBytes.toString('hex', 0, 8), '89504e470d0a1a0a', 'iOS touch icon must have a PNG signature');
  assert.equal(appleBytes.readUInt32BE(16), 180, 'iOS touch icon width must be 180px');
  assert.equal(appleBytes.readUInt32BE(20), 180, 'iOS touch icon height must be 180px');
  const favicon = await page.request.get(baseUrl + '/favicon.svg');
  assert.equal(favicon.status(), 200, 'SVG browser favicon must be available');
  assert.match(await favicon.text(), /<svg[\\s>]/i, 'browser favicon must contain SVG markup');
  const workerResponse = await page.request.get(baseUrl + '/service-worker.js');
  assert.equal(workerResponse.status(), 200, 'Service worker must be available');

  assert.deepEqual(pageErrors, [], 'Browser must not report uncaught application errors');
  await context.close();
  process.stdout.write('PASS: browser profile navigation, mobile All Apps, 390/360/320px overflow, PWA manifest and static assets.\n');
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}
