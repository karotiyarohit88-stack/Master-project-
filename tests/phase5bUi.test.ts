import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('shared page feedback component exposes loading, empty, error and success states accessibly', () => {
  const component = read('src/components/PageState.tsx');
  for (const state of ['loading', 'empty', 'error', 'success']) assert.ok(component.includes(`'${state}'`), state + ' state must exist');
  assert.match(component, /role=\{role\}/);
  assert.match(component, /aria-live=/);
  assert.match(component, /actionLabel/);
});

test('sign-in and profile screens use shared, user-friendly feedback states', () => {
  const auth = read('src/components/AuthGate.tsx');
  const profile = read('src/components/ProfileDashboard.tsx');
  assert.match(auth, /<PageState state="loading"/);
  for (const state of ['loading', 'empty', 'error', 'success']) assert.ok(profile.includes(`state="${state}"`), state + ' profile state must be rendered');
  assert.match(profile, /We could not load your account details/);
  assert.doesNotMatch(profile, /data\.error/);
});

test('floating voice guide stays clear of mobile bottom navigation', () => {
  const guide = read('src/components/UniversalVoiceGuide.tsx');
  assert.match(guide, /bottom-\[calc\(5rem\+env\(safe-area-inset-bottom\)\)\] right-3 sm:bottom-4/);
  assert.match(guide, /#1d4ed8/);
});


test('shared feedback states are integrated across primary workspace pages', () => {
  const pages = [
    'src/components/SocialDashboard.tsx',
    'src/components/AutoPilotCenter.tsx',
    'src/components/AnalyticsCenter.tsx',
    'src/components/AutomationLogsCenter.tsx',
    'src/components/AAKSHWorkspaceCenter.tsx',
    'src/components/DurableTaskQueuePanel.tsx',
    'src/components/ConnectionsCenter.tsx',
    'src/components/VideoGeneratorCenter.tsx',
    'src/components/PublishingCenter.tsx'
  ];
  for (const path of pages) {
    const page = read(path);
    assert.match(page, /PageState/, path + ' should use shared feedback states');
  }
});

test('PWA manifest has standalone launch, royal-blue theme and required icon sizes', () => {
  const manifest = JSON.parse(read('public/manifest.json'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#1d4ed8');
  assert.ok(manifest.icons.some((icon: any) => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some((icon: any) => icon.sizes === '512x512'));
});

test('browser E2E and Play Store readiness material are wired into the repository', () => {
  const pkg = JSON.parse(read('package.json'));
  const ci = read('.github/workflows/ci.yml');
  assert.match(pkg.scripts['test:e2e'], /playwright/);
  assert.match(ci, /playwright install/);
  assert.match(ci, /npm run test:e2e/);
  assert.ok(read('tests/e2e/smoke.mjs').includes('setViewportSize'));
  assert.ok(read('docs/PWA_RELEASE_CHECKLIST.md').includes('Android'));
  assert.ok(read('docs/PLAY_STORE_READINESS.md').includes('Data safety'));
});
