import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const profile = readFileSync(new URL('../src/components/ProfileDashboard.tsx', import.meta.url), 'utf8');
const voiceGuide = readFileSync(new URL('../src/components/UniversalVoiceGuide.tsx', import.meta.url), 'utf8');

test('profile exposes the three dashboard destinations without replacing existing profile actions', () => {
  assert.match(profile, /Main Assistant Dashboard/);
  assert.match(profile, /onSelectView\('command'\)/);
  assert.match(profile, /YouTube Autopilot/);
  assert.match(profile, /onSelectView\('youtubeAutopilot'\)/);
  assert.match(profile, /Logs \/ Settings Dashboard/);
  assert.match(profile, /onSelectView\('logs'\)/);
  assert.match(profile, /onOpenSettings/);
});

test('voice guide scroll panel is isolated, opaque and bounded on auth screens', () => {
  assert.match(voiceGuide, /authScreen \? "z-\[30\]" : "z-\[80\]"/);
  assert.match(voiceGuide, /isolate/);
  assert.match(voiceGuide, /bg-white/);
  assert.match(voiceGuide, /overflow-x-hidden overflow-y-auto overscroll-contain/);
});
