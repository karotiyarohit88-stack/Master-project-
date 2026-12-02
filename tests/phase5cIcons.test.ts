import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root));
const dims = (bytes: Buffer) => ({ signature: bytes.subarray(0,8).toString('hex'), width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bitDepth: bytes[24], colorType: bytes[25] });

test('manifest declares real PNG launcher icons including maskable artwork', () => {
 const manifest = JSON.parse(readFileSync(new URL('public/manifest.json', root), 'utf8'));
 assert.deepEqual(manifest.icons, [
  {src:'/icons/icon-192.png',sizes:'192x192',type:'image/png',purpose:'any'},
  {src:'/icons/icon-512.png',sizes:'512x512',type:'image/png',purpose:'any'},
  {src:'/icons/icon-maskable-512.png',sizes:'512x512',type:'image/png',purpose:'maskable'}
 ]);
});

test('launcher PNGs have valid signatures, expected dimensions and RGBA encoding', () => {
 for (const [path,size] of [['public/icons/icon-192.png',192],['public/icons/icon-512.png',512],['public/icons/icon-maskable-512.png',512]] as Array<[string,number]>) {
  const image=dims(read(path)); assert.equal(image.signature,'89504e470d0a1a0a',path); assert.equal(image.width,size,path); assert.equal(image.height,size,path); assert.equal(image.bitDepth,8,path); assert.equal(image.colorType,6,path);
 }
});
