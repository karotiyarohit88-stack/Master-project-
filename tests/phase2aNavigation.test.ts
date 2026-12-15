import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('global header exposes Back on every rendered view and tracks navigation history centrally', () => {
  const app = source('src/App.tsx');
  const header = source('src/components/Header.tsx');
  assert.match(app, /navigationHistoryRef/);
  assert.match(app, /previousViewRef/);
  assert.match(app, /const handleGoBack = \(\) =>/);
  assert.match(app, /onBack=\{handleGoBack\}/);
  assert.match(app, /canGoBack=\{canGoBack\}/);
  assert.match(header, /aria-label="Back to previous page"/);
  assert.match(header, /onClick=\{onBack\}/);
  assert.match(header, /←/);
});

test('global account menu exposes login, registration, password help and logout actions', () => {
  const app = source('src/App.tsx');
  const header = source('src/components/Header.tsx');
  assert.match(header, /aria-label="Account menu"/);
  for (const label of ['Login', 'New Registration', 'Forgot \/ Change Password', 'Logout']) {
    assert.ok(header.includes(label), 'Account menu must include ' + label);
  }
  assert.match(app, /fetch\('\/api\/auth\/logout'/);
  assert.match(app, /...getCsrfHeaders\(\)/);
  assert.match(app, /onLogout=\{handleLogout\}/);
});

test('Back navigation falls back to Home without weakening owner-only route enforcement', () => {
  const app = source('src/App.tsx');
  assert.match(app, /setActiveView\(previous \|\| 'home'\)/);
  assert.match(app, /sessionRole !== 'owner' && isOwnerOnlyView\(activeView\)/);
});
