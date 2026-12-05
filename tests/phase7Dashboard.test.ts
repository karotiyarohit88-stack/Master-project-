import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const profile = readFileSync(new URL('../src/components/ProfileDashboard.tsx', import.meta.url), 'utf8');
const voiceGuide = readFileSync(new URL('../src/components/UniversalVoiceGuide.tsx', import.meta.url), 'utf8');

test('profile hub retains classic assistant and exposes the complete nine-dashboard hub', () => {
  assert.match(profile, /AI Old Command Center/);
  assert.match(profile, /view: 'command'/);
  assert.match(profile, /YouTube Cartoon Clone Autopilot/);
  assert.match(profile, /view: 'youtubeAutopilot'/);
  assert.match(profile, /9 Dashboards/);
  assert.match(profile, /onOpenSettings/);
});

test('voice guide scroll panel is isolated, opaque and bounded on auth screens', () => {
  assert.match(voiceGuide, /authScreen \? "z-\[30\]" : "z-\[80\]"/);
  assert.match(voiceGuide, /isolate/);
  assert.match(voiceGuide, /bg-white/);
  assert.match(voiceGuide, /overflow-x-hidden overflow-y-auto overscroll-contain/);
});
