import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const binDir = process.env.PATH.split(delimiter).find((entry) => existsSync(join(entry, 'playwright')));
assert.ok(binDir, 'Playwright must be provided by the npm exec environment');
const playwrightCli = realpathSync(join(binDir, 'playwright'));
const playwrightPackage = dirname(playwrightCli);
const { chromium } = await import(pathToFileURL(join(playwrightPackage, 'index.mjs')).href);

const port = 4173;
const baseUrl = `http://127.0.0.1:${port}`;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const server = spawn(npm, ['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {stdio:'ignore',env:{...process.env,CI:'true'}});
let browser;
try {
 let ready=false;
 for(let attempt=0;attempt<60;attempt++){if(server.exitCode!==null)throw new Error('Vite preview exited before becoming ready');try{const response=await fetch(baseUrl);if(response.ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,1000));}
 assert.ok(ready,'Vite preview did not become ready within 60 seconds');
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:1365,height:900}});
 const page=await context.newPage();
 const pageErrors=[];
 page.on('pageerror',error=>pageErrors.push(error.message));
 await page.route('**/api/**',async route=>{const url=new URL(route.request().url());if(url.pathname==='/api/auth/me')return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({user:{id:'e2e-owner',email:'owner@example.test',displayName:'Test Owner',role:'owner'}})});return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'Test fixture: unavailable'})});});
 await page.route('**/healthz',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({status:'ok',backend:'online'})}));
 await page.goto(baseUrl,{waitUntil:'domcontentloaded'});
 await page.getByRole('button',{name:/account menu/i}).waitFor({timeout:25000});
 assert.match(await page.title(),/AAKSH AI AUTOPILOT/i);
 await page.getByRole('button',{name:/account menu/i}).click();
 await page.getByRole('menuitem',{name:/my profile & account/i}).click();
 await page.getByRole('heading',{name:'My Profile'}).waitFor();
 assert.ok((await page.getByText('Test Owner').count())>0);
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
 await page.getByRole('button',{name:/back to previous page/i}).click();
 await page.getByRole('button',{name:/open all apps and modules/i}).click();
 await page.getByRole('dialog',{name:/all apps and modules/i}).waitFor();
 await page.getByRole('button',{name:/close all apps/i}).click();
 for(const width of [360,320]){await page.setViewportSize({width,height:800});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false,`${width}px viewport must not have horizontal overflow`);}
 const pwa=await page.evaluate(async()=>{const response=await fetch('/manifest.json');return{status:response.status,manifest:await response.json()};});
 assert.equal(pwa.status,200);
 assert.equal(pwa.manifest.display,'standalone');
 assert.ok(pwa.manifest.icons.some(icon=>icon.sizes==='192x192'));
 assert.ok(pwa.manifest.icons.some(icon=>icon.sizes==='512x512'));
 for(const icon of pwa.manifest.icons){
  const response=await page.request.get(baseUrl+icon.src);
  assert.equal(response.status(),200,`${icon.src} must be available`);
  assert.equal((response.headers()['content-type']||'').split(';')[0].trim(),icon.type,`${icon.src} MIME type`);
  if(icon.type==='image/svg+xml'){const svg=await response.text();assert.match(svg,/<svg/i);assert.match(svg,/#1d4ed8|#2563eb/i);}
  if(icon.type==='image/png'){const bytes=await response.body();assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a');const expected=icon.sizes==='192x192'?192:512;assert.equal(bytes.readUInt32BE(16),expected);assert.equal(bytes.readUInt32BE(20),expected);}
 }
 const apple=await page.request.get(baseUrl+'/apple-touch-icon.png');
 assert.equal(apple.status(),200);
 assert.ok((apple.headers()['content-type']||'').includes('image/png'));
 const appleBytes=await apple.body();
 assert.equal(appleBytes.toString('hex',0,8),'89504e470d0a1a0a');
 assert.equal(appleBytes.readUInt32BE(16),180);
 assert.equal(appleBytes.readUInt32BE(20),180);
 const favicon=await page.request.get(baseUrl+'/favicon.svg');
 assert.equal(favicon.status(),200);
 assert.match(await favicon.text(),/<svg/i);
 assert.equal((await page.request.get(baseUrl+'/service-worker.js')).status(),200);
 assert.deepEqual(pageErrors,[]);
 await context.close();
 process.stdout.write('PASS: browser navigation, mobile overflow, PNG/SVG PWA icons and iOS touch icon.\\n');
} finally {if(browser)await browser.close();server.kill('SIGTERM');}
