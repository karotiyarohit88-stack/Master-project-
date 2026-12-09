import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('Phase 2F messages view is wired into the existing Messages navigation', () => {
  const app = read('src/App.tsx');
  const header = read('src/components/Header.tsx');
  assert.match(app, /import \{ DirectMessagesPanel \}/);
  assert.match(app, /activeView === 'messages' && <DirectMessagesPanel \/>/);
  assert.match(header, /id: 'messages', label: 'Messages'/);
});

test('direct messages UI uses the tenant messaging API and server-confirmed message data', () => {
  const ui = read('src/components/DirectMessagesPanel.tsx');
  for (const endpoint of [
    '/api/aaksh/social/messages/conversations',
    '/messages',
    '/read'
  ]) assert.ok(ui.includes(endpoint), endpoint + ' endpoint must be used');
  assert.match(ui, /'Idempotency-Key': key/);
  assert.match(ui, /data\?\.message\?\.id/);
  assert.match(ui, /setMessages\(items => items\.some\(item => item\.id === data\.message\.id\)/);
  assert.match(ui, /unreadCount/);
  assert.match(ui, /setConversations\(items => items\.map\(item => item\.id === conversation\.id \? \{ \.\.\.item, unreadCount: 0 \}/);
  assert.match(ui, /No demo messages are displayed/);
});

test('messaging UI explains setup-required, idempotency conflicts and inactive membership without fake success', () => {
  const ui = read('src/components/DirectMessagesPanel.tsx');
  assert.match(ui, /status === 503/);
  assert.match(ui, /database migration/);
  assert.match(ui, /status === 409/);
  assert.match(ui, /different message body/);
  assert.match(ui, /status === 404/);
  assert.match(ui, /membership active नहीं है/);
  assert.match(ui, /Server ने saved message की पुष्टि नहीं की/);
  assert.match(ui, /Message को sent नहीं दिखाया गया/);
});

test('direct messages retain the royal-blue mobile-first visual language', () => {
  const ui = read('src/components/DirectMessagesPanel.tsx');
  assert.match(ui, /bg-blue-700/);
  assert.match(ui, /sm:p-5/);
  assert.match(ui, /grid-cols-1/);
  assert.match(ui, /lg:grid-cols-/);
});
