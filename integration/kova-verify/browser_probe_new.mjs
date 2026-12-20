import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(process.env.XK_PLAYWRIGHT_PKG || import.meta.url);
const { chromium } = require('playwright-core');
const url = process.argv[2] || 'http://127.0.0.1:8090/';
const waitMs = Number(process.argv[3] || 25000);
const exe = process.argv[4] || '';
const out = process.argv[5] || 'newprobe';
const consoleLogs=[]; const pageErrors=[]; let shaderFail=0, ctxLost=0, sceneOk=0, reqs=[];
const browser = await chromium.launch({ executablePath: exe || undefined, headless: true, args: ['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport:{width:720,height:1280}, hasTouch:true, isMobile:true });
page.on('console', m => { const t=m.text(); if(/compilation failed/.test(t)) shaderFail++; if(/loseContext|CONTEXT_LOST/.test(t)) ctxLost++; if(/Success to load scene/.test(t)) sceneOk++; consoleLogs.push({type:m.type(), text:t.slice(0,300)}); });
page.on('pageerror', e => pageErrors.push(String(e.message).slice(0,300)));
page.on('request', r => reqs.push(r.url()));
await page.goto(url, { waitUntil:'load' });
await page.waitForTimeout(waitMs);
let state=null; try { state = await page.evaluate(()=>({ status: document.getElementById('bootStatus')?.textContent, webgl: !!document.getElementById('GameCanvas')?.getContext('webgl'), app: typeof System!=='undefined' && !!window.cc, canvas:[window.canvas?.width, window.canvas?.height], bootLogTail: document.getElementById('bootLog')?.textContent?.slice(-1500), screens: [...document.querySelectorAll('canvas')].length })); } catch(e) { state={err:e.message}; }
const shot = `integration/kova-verify/${out}.png`;
try { await page.screenshot({ path: shot }); } catch {}
fs.writeFileSync(`integration/kova-verify/${out}.json`, JSON.stringify({url, exe: exe||'playwright-default', state, shaderFail, ctxLost, sceneOk, pageErrors, consoleLogs: consoleLogs.slice(-40), reqs: [...new Set(reqs)].slice(-30), shot}, null, 2));
console.log(JSON.stringify({shaderFail, ctxLost, sceneOk, state: {status: state?.status, webgl: state?.webgl, app: state?.app, canvas: state?.canvas, tail: state?.bootLogTail?.split('\n').slice(-5)}, pageErrors: pageErrors.slice(0,3), shot}, null, 1));
await browser.close();
