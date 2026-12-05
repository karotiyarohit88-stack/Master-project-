import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('PWA manifest and startup screen use the approved royal-blue splash color', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'));
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal(manifest.background_color, '#2563eb');
  assert.equal(manifest.theme_color, '#2563eb');
  assert.ok(index.includes('<meta name="theme-color" content="#2563eb" />'));
  assert.ok(index.includes('#app-startup{') && index.includes('background:#2563eb'));
});

test('service worker invalidates the previous cached app shell and manifest', () => {
  const serviceWorker = readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');
  assert.ok(serviceWorker.includes('master-project-shell-v7'));
  assert.ok(!serviceWorker.includes('master-project-shell-v6'));
  assert.ok(serviceWorker.includes("'/manifest.json'"));
});
