import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
test('remaining specialized modules share the page feedback component', () => {
 for (const path of ['src/components/OwnerApprovalPanel.tsx','src/components/ScheduleManager.tsx','src/components/SecretManagerPanel.tsx','src/components/ConversationDrawer.tsx','src/components/GitHubCodeExplorer.tsx','src/components/SocialExtensionsPanel.tsx','src/components/LiveSearchPanel.tsx']) assert.match(read(path), /PageState/, path + ' should use PageState');
});
test('specialized UI modules use the approved royal-blue accent rather than emerald branding', () => {
 for (const path of ['src/components/OwnerApprovalPanel.tsx','src/components/ScheduleManager.tsx','src/components/SecretManagerPanel.tsx','src/components/ConversationDrawer.tsx','src/components/GitHubCodeExplorer.tsx','src/components/SocialExtensionsPanel.tsx','src/components/LiveSearchPanel.tsx','src/components/VoiceStudioCenter.tsx','src/components/CameraMediaStudio.tsx']) assert.doesNotMatch(read(path), /emerald-(?:50|100|200|500|600|700|800|900)/, path + ' retains emerald classes');
});
