import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const profile = read('src/components/ProfileDashboard.tsx');
const header = read('src/components/Header.tsx');
const app = read('src/App.tsx');
const social = read('src/components/SocialDashboard.tsx');
const auth = read('src/components/AuthGate.tsx');
const guide = read('src/components/UniversalVoiceGuide.tsx');
const setup = read('src/components/SuperAppDashboard.tsx');
const nav = read('src/utils/navigation.ts');
const types = read('src/types.ts');

test('Profile hub exposes exactly the nine requested dedicated dashboards', () => {
  for (const label of [
    'YouTube Cartoon Clone Autopilot', 'AI Video Generator', 'AI Video Game Generator',
    'AI Video Call & Chat', 'Live News Dashboard', 'Marketing & Business Growth',
    'All-in-One AI Generator Studio', 'Link & Profile Sharing Dashboard', 'AI Old Command Center'
  ]) assert.ok(profile.includes(label), 'Missing dashboard card: ' + label);
  for (const view of ['youtubeAutopilot','video','gameGenerator','videoCall','liveNews','marketingGrowth','generatorStudio','sharing','command']) {
    assert.match(types, new RegExp("'" + view + "'"));
    assert.ok(app.includes("activeView === '" + view + "'") || app.includes("'" + view + "'"), 'Missing App route ' + view);
  }
});

test('Home feed prioritizes video upload, live share, media posts and profile sharing', () => {
  for (const label of ['Video Upload','Live Share','Media Posts Feed','Link / Profile Share']) assert.ok(social.includes(label));
  assert.match(social, /id="media-posts-feed"/);
  assert.doesNotMatch(social, /<OwnerApprovalPanel\s*\/>/);
});

test('three-dot menu contains the requested Owner system tools and keeps settings reachable', () => {
  for (const label of ['Approval Gateway','Emergency Halt Status','Activity Logs','Team Invitations','Account Settings']) assert.ok(header.includes(label));
  assert.match(header, /userRole === 'owner'/);\n  assert.doesNotMatch(nav, /view: 'approvals'.*ownerOnly: true/);
  assert.match(header, /owner-invitation-panel/);
});

test('Emergency Halt uses the existing Owner-only CSRF-protected server API and server-confirmed state', () => {
  assert.match(setup, /fetch\('\/api\/emergency-halt'/);
  assert.match(setup, /confirm: true, halted: nextHalted, reason/);
  assert.match(setup, /getCsrfHeaders/);
  assert.match(setup, /data\.state/);
  assert.match(setup, /role !== 'owner'/);
});

test('AI Mic and Speaker Guide remains global, multilingual, screen-aware and voice-capable', () => {
  assert.match(auth, /<UniversalVoiceGuide\s*\/>/);
  assert.match(guide, /pageText/);
  assert.match(guide, /\/api\/ai\/page-guide/);
  assert.match(guide, /createRecognition/);
  assert.match(guide, /Read full screen|पूरी स्क्रीन पढ़ें/);
  assert.match(guide, /#1d4ed8/);
});

test('new workspaces truthfully show setup_required and Owner Approval Gate without fake completion', () => {
  assert.match(setup, /setup_required/);
  assert.match(setup, /Owner Approval Gate/);
  assert.match(setup, /No API call, external action, paid usage, or successful generation is claimed/);
  assert.match(setup, /No live-streaming provider/);
});

test('existing authentication, single AAKSH brand asset and Phase 8 dashboard are retained', () => {
  assert.match(auth, /data-auth-screen="true"/);
  assert.match(auth, /First Owner/);
  assert.match(auth, /Invitation/);
  assert.match(app, /YouTubeAutopilotDashboard/);
  assert.match(header, /aaksh-ai-autopilot-icon\.svg/);
});

test('no Phase 9 production migrations or paid API activation were introduced', () => {
  assert.doesNotMatch(setup, /fetch\(['"]\/api\/(?:billing|subscribe|purchase)/);
  assert.doesNotMatch(app, /RUN_DB_MIGRATIONS\s*=\s*true/);
  assert.match(nav, /youtubeAutopilot/);
});
