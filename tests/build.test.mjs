// Phase 0: the build makes standalone pages. R-10: the shipped files make no network requests.

import vm from 'node:vm';
import fs from 'node:fs';
import { buildPage, bundle, CODEC_MODULES, PAGES } from '../tools/build.mjs';
import { assert } from './lib/session.mjs';

export const tests = [
  {
    name: 'D30: the app page has the WebAssembly bytes once (for the page), the worker code has none',
    fn() {
      const html = buildPage('app/index.html'); // the documented build (names as in the sources)
      const b64 = /KERNELS_WASM = '([A-Za-z0-9+/=]{1000,})'/g;
      assert([...html.matchAll(b64)].length === 1, 'the bytes must be in the page once');
      const worker = JSON.parse(html.match(/const WORKER_SRC = (".*?");\n/s)[1]);
      assert(!/[A-Za-z0-9+/]{4000,}/.test(worker), 'the worker code must not have the bytes');
      assert(/setKernelsModule/.test(worker), 'the worker takes the module from the page');
    },
  },
  {
    name: 'index.html (GitHub Pages) and dist are the same as a new build (minified, and the documented copy)',
    fn() {
      const root = new URL('..', import.meta.url);
      const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');
      const stale = (f) => `${f} is not the current build: run node tools/build.mjs`;
      for (const [tpl, out, opts] of PAGES) assert(read(`dist/${out}`) === buildPage(tpl, opts), stale(`dist/${out}`));
      assert(read('index.html') === read(`dist/${PAGES[0][1]}`), stale('index.html'));
    },
  },
  {
    name: 'the minified app: much smaller, no source comments, the scripts and the worker code compile',
    fn() {
      const min = buildPage('app/index.html', { minify: true }), doc = buildPage('app/index.html');
      assert(min.length < 0.75 * doc.length, `minified ${min.length} of ${doc.length} bytes`);
      assert(min.startsWith('<!-- neomosh v'), 'the version comment stays');
      assert(!/<!--(?! neomosh v)/.test(min) && !/\/\/ ---- codec/.test(min), 'source comments left');
      const scripts = [...min.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
      for (const s of scripts) new vm.Script(s, { filename: 'min' });
      const ctx = {};
      vm.runInNewContext(scripts[0].replace(/\bconst\b/, 'var'), ctx); // VERSION and WORKER_SRC
      assert(typeof ctx.WORKER_SRC === 'string' && ctx.WORKER_SRC.length > 10000, 'WORKER_SRC');
      new vm.Script(ctx.WORKER_SRC, { filename: 'worker' });
      assert(ctx.WORKER_SRC.length < 0.75 * JSON.parse(doc.match(/const WORKER_SRC = (".*?");\n/s)[1]).length, 'the worker code is minified');
    },
  },
  {
    name: 'each page builds, with no external URLs',
    fn() {
      for (const [tpl, , opts] of PAGES) {
        const html = buildPage(tpl, opts);
        assert(!/@(VERSION|WORKER|css|js|modules)/.test(html.replace(/@media/g, '')), `${tpl}: marker left`);
        assert(!/https?:\/\//i.test(html), `${tpl}: contains a URL`);
        assert(!/\b(fetch|XMLHttpRequest|importScripts|WebSocket)\s*\(/.test(html), `${tpl}: network API`);
        // Each inline script compiles.
        for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(m[1], { filename: tpl });
      }
    },
  },
  {
    name: 'the codec bundle runs as a classic script (worker) and encodes/decodes',
    fn() {
      const code = bundle(CODEC_MODULES) + `
        const enc = new Encoder(32, 32), dec = new Decoder(32, 32);
        const Y = new Uint8Array(1024).fill(100), U = new Uint8Array(256).fill(128), V = new Uint8Array(256).fill(128);
        for (let t = 0; t < 3; t++) { Y[t * 40] = 200; dec.decodePacket(enc.encode(Y, U, V)); }
        result = dec.Y.every((v, i) => v === enc.recY[i]);`;
      const ctx = { result: false };
      vm.runInNewContext(code, ctx);
      assert(ctx.result === true, 'bundle encode/decode mismatch');
    },
  },
];
