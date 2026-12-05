import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

test('all vector brand assets preserve the original white A and sparkle artwork', () => {
 const canonical = read('public/aaksh-ai-autopilot-icon.svg');
 for (const path of ['public/icon-192.svg','public/icon-512.svg','public/favicon.svg','public/apple-touch-icon.svg']) {
  const asset = read(path).replace(/width="\d+" height="\d+"/, 'width="512" height="512"');
  assert.equal(asset, canonical, path);
 }
 assert.match(canonical, /stop-color="#1d4ed8"/);
 assert.match(canonical, /stop-color="#2563eb"/);
 assert.match(canonical, /M116 326 220 135Q256 70 292 135l104 191/);
 assert.match(canonical, /M145 326 235 160Q256 122 277 160l90 166/);
 assert.match(canonical, /M76 92l5 14 14 5/);
 assert.doesNotMatch(canonical, /#1877F2|#0B3D91/);
 const maskable = read('public/icon-maskable.svg');
 assert.match(maskable, /<rect width="512" height="512" fill="url\(#n\)"\/>/);
 assert.match(maskable, /M116 326 220 135Q256 70 292 135l104 191/);
 assert.match(maskable, /M76 92l5 14 14 5/);
});

test('Android PNG launcher fallbacks are valid and match required dimensions', () => {
 for (const [path, size] of [['public/icon-192.png', 192], ['public/icon-512.png', 512]] as const) {
  const png = readFileSync(new URL(path, root));
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a', path + ' PNG signature');
  assert.equal(png.readUInt32BE(16), size, path + ' width');
  assert.equal(png.readUInt32BE(20), size, path + ' height');
  assert.ok(png.length > 1000, path + ' must not be an empty placeholder');
 }
});

test('all app avatar and header surfaces use the canonical brand source', () => {
 for (const path of [
  'src/components/AuthGate.tsx',
  'src/components/Header.tsx',
  'src/components/HomeDashboard.tsx',
  'src/components/ConversationDrawer.tsx',
  'src/components/ChatMessage.tsx',
  'src/components/FloatingChatWidget.tsx'
 ]) assert.match(read(path), /\/aaksh-ai-autopilot-icon\.svg/, path);
 assert.doesNotMatch(read('src/components/AuthGate.tsx'), /<svg role="img" aria-label="AAKSH AI AUTOPILOT logo"/);
 for (const path of ['src/components/ConversationDrawer.tsx','src/components/ChatMessage.tsx','src/components/FloatingChatWidget.tsx']) {
  assert.doesNotMatch(read(path), /1791973196299_d0ac9fe0\.png/);
 }
});

test('browser, Apple touch and PWA metadata resolve to royal-blue icons', () => {
 const html = read('index.html');
 assert.match(html, /href="\/favicon\.svg"/);
 assert.match(html, /href="\/apple-touch-icon\.png"/);
 assert.ok(existsSync(new URL("public/apple-touch-icon.png", root)));
 const manifest = JSON.parse(read('public/manifest.json'));
 assert.equal(manifest.theme_color, '#1d4ed8');
 assert.equal(manifest.background_color, '#1d4ed8');
 assert.deepEqual(manifest.icons, [
  {src:'/icon-192.png',sizes:'192x192',type:'image/png',purpose:'any'},
  {src:'/icon-512.png',sizes:'512x512',type:'image/png',purpose:'any'},
  {src:'/icon-192.svg',sizes:'192x192',type:'image/svg+xml',purpose:'any'},
  {src:'/icon-512.svg',sizes:'512x512',type:'image/svg+xml',purpose:'any'},
  {src:'/icon-maskable.svg',sizes:'512x512',type:'image/svg+xml',purpose:'maskable'}
 ]);
});

test('superseded dark-logo binary assets are absent', () => {
 for (const path of [
  'public/icons/icon-192.png',
  'public/icons/icon-512.png',
  'public/icons/icon-maskable-512.png',
  'public/assets/aistudio/1791973196299_d0ac9fe0.png'
 ]) assert.equal(existsSync(new URL(path, root)), false, path);
});

test('repository-wide src and public scan contains no superseded dark-logo references', () => {
 const walk = (directory: string): string[] => readdirSync(new URL(directory, root), { withFileTypes: true }).flatMap(entry => {
  const child = directory + '/' + entry.name;
  return entry.isDirectory() ? walk(child) : [child];
 });
 const staleTokens = ['#1877F2','#0B3D91','/assets/aistudio/1791973196299_d0ac9fe0.png','/icons/icon-192.png','/icons/icon-512.png','/icons/icon-maskable-512.png'];
 const textPaths = [...walk('src'), ...walk('public')].filter(path => /\.(tsx?|jsx?|mjs|cjs|json|html|css|svg)$/i.test(path));
 const matches: string[] = [];
 for (const path of textPaths) {
  const source = read(path);
  for (const token of staleTokens) if (source.includes(token)) matches.push(path + ' -> ' + token);
 }
 assert.deepEqual(matches, []);
});
