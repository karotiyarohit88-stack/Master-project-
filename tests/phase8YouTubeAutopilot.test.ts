import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dashboard = readFileSync(new URL('../src/components/YouTubeAutopilotDashboard.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/types.ts', import.meta.url), 'utf8');
const navigation = readFileSync(new URL('../src/utils/navigation.ts', import.meta.url), 'utf8');
const phase4 = readFileSync(new URL('../server/phase4ActiveServices.ts', import.meta.url), 'utf8');
const profile = readFileSync(new URL('../src/components/ProfileDashboard.tsx', import.meta.url), 'utf8');

test('dedicated YouTube dashboard is a separate Owner-only navigation view', () => {
  assert.match(types, /'youtubeAutopilot'/);
  assert.match(app, /activeView === 'youtubeAutopilot'.*YouTubeAutopilotDashboard/s);
  assert.match(navigation, /view: 'youtubeAutopilot'.*ownerOnly: true/);
  assert.match(profile, /view: 'youtubeAutopilot'/);\n  assert.match(profile, /onSelectView\(item\.view\)/);
  assert.match(dashboard, /if \(!isOwner\)/);
});

test('schedule and Autopilot controls are safe preview-only and default OFF', () => {
  assert.match(dashboard, /useState\(false\).*scheduleEnabled/s);
  assert.match(dashboard, /useState\(false\).*autopilotOn/s);
  assert.match(dashboard, /Preview only — schedule is not persisted or armed/);
  assert.match(dashboard, /OFF blocks new draft staging/);
  assert.match(dashboard, /does not replace the server Emergency Halt/);
  assert.doesNotMatch(dashboard, /fetch\(['"]\/api\/schedules/);
});

test('script preview is explicitly a local editable starter, not a claimed AI result', () => {
  assert.match(dashboard, /createScriptPreview/);
  assert.match(dashboard, /Hook/);
  assert.match(dashboard, /Main Body/);
  assert.match(dashboard, /Outro/);
  assert.match(dashboard, /not an AI-generated or fact-checked script/);
  assert.match(dashboard, /Trending provider: setup_required/);
});

test('clone and voice provider readiness are not overstated', () => {
  assert.match(dashboard, /Avatar clone: setup_required/);
  assert.match(dashboard, /Configured · not verified/);
  assert.match(dashboard, /No avatar asset, identity consent, or generation provider is assumed/);
  assert.match(dashboard, /does not call paid voice\/video APIs/);
});

test('only existing HTTPS video assets can be staged, with private status and approval gateway', () => {
  assert.match(dashboard, /videoUrl, privacyStatus: 'private'/);
  assert.match(dashboard, /Only HTTPS video URLs are accepted/);
  assert.match(dashboard, /approval-requests/);
  assert.match(dashboard, /Confirm Owner Approval/);
  assert.match(dashboard, /Public posting is intentionally unavailable/);
});

test('tenant-scoped action listing exposes only the metadata needed for private preview', () => {
  assert.match(phase4, /original_prompt/);
  assert.match(phase4, /payload->>'summary' AS summary/);
  assert.match(phase4, /payload->>'videoUrl' AS video_url/);
  assert.match(phase4, /payload->>'privacyStatus' AS privacy_status/);
  assert.match(phase4, /WHERE tenant_id=\$1 AND owner_id=\$2/);
});
