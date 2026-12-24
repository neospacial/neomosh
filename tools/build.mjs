// Build: inline all sources into one standalone HTML file for each page (R-10).
//   dist/neomosh-v<version>.html             the app, minified
//   dist/neomosh-v<version>-documented.html  the app with all comments and names (for reading and debugging)
//   dist/neomosh-bench-v<version>.html       the benchmark page (plan §13.5)
//   index.html                               a copy of the minified app, for GitHub Pages (the repository root)
// Usage: node tools/build.mjs (run npm install first: the minifier, esbuild, is a dev dependency only;
// the pages have no libraries)
//
// HTML templates use these markers:
//   <!--@css:path-->      inline a stylesheet
//   <!--@js:path-->       inline a classic script
//   <!--@modules:a,b-->   inline ES modules (paths from src/), bundled into one classic script
//   "@WORKER:a.js,b.js"   a JSON string with the bundled modules (for a Blob URL worker).
//                         The name "codec" means all CODEC_MODULES.
//   @VERSION@             the version from package.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
export const VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

// Codec modules in dependency order.
export const CODEC_MODULES = [
  'codec/bitio.js', 'codec/tables.js', 'codec/transform.js', 'codec/inter.js', 'codec/mvpred.js',
  'codec/cavlc.js', 'codec/intra.js', 'codec/headers.js', 'codec/color.js', 'codec/wasm-bytes.js', 'codec/wasm.js',
  'codec/decoder.js', 'codec/encoder.js',
];

const IMPORT_RE = /^import\s[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm;
const EXPORT_RE = /^export\s+((?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z0-9_$]+))/gm;

// Bundle ES modules into one classic script. Each module runs in its own function scope.
// Its exports become top-level constants, which the next modules use in place of their imports.
export function bundle(files) {
  const parts = [];
  for (const f of files) {
    let code = fs.readFileSync(path.join(src, f), 'utf8');
    code = code.replace(IMPORT_RE, '');
    const names = [];
    code = code.replace(EXPORT_RE, (m, decl, name) => {
      names.push(name);
      return decl;
    });
    if (/^export\s/m.test(code)) throw new Error(`${f}: unsupported export form`);
    parts.push(`// ---- ${f}\nconst { ${names.join(', ')} } = (() => {\n${code}\nreturn { ${names.join(', ')} };\n})();\n`);
  }
  return parts.join('\n');
}

const safeScript = (s) => s.replace(/<\/script/gi, '<\\/script');

// The minifier (esbuild, a dev dependency). Loaded only for a minified build.
let esbuild = null;
function minifier() {
  if (!esbuild) {
    try {
      esbuild = createRequire(import.meta.url)('esbuild');
    } catch {
      throw new Error('The minifier is not installed: run npm install');
    }
  }
  return esbuild;
}

// Minify a classic script or a stylesheet. Top-level names of a classic script stay (the scripts of a
// page share them, for example VERSION and WORKER_SRC); the names inside the module scopes get short.
// The syntax is not changed (no target): the code runs as written.
function minifyCode(code, loader) {
  return minifier().transformSync(code, { loader, minify: true, legalComments: 'none', charset: 'utf8' }).code;
}
// "codec": all CODEC_MODULES. "codec-nobytes": the same without the WebAssembly bytes (the app
// workers: the page compiles the module once and gives it to them, D30).
const moduleList = (list) => list.split(',').flatMap((s) => {
  const t = s.trim();
  if (t === 'codec') return CODEC_MODULES;
  if (t === 'codec-nobytes') return CODEC_MODULES.map((m) => (m === 'codec/wasm-bytes.js' ? 'codec/wasm-none.js' : m));
  return [t];
});

// minify: the scripts (also the worker code), the stylesheets, and the HTML comments (not the first
// line, the version) are minified. Else the page has the sources as they are.
export function buildPage(template, { minify = false } = {}) {
  const dir = path.join(src, path.dirname(template));
  let html = fs.readFileSync(path.join(src, template), 'utf8');
  const js = (code) => (minify ? minifyCode(code, 'js') : code);
  const css = (code) => (minify ? minifyCode(code, 'css') : code);
  if (minify) {
    // HTML comments, but not the build markers and not the version comment of the first line.
    const nl = html.indexOf('\n') + 1;
    html = html.slice(0, nl) + html.slice(nl).replace(/<!--(?!@)[\s\S]*?-->\s*/g, '');
  }
  html = html.replace(/<!--@css:([^>]+?)-->/g, (m, f) => `<style>\n${css(fs.readFileSync(path.join(dir, f), 'utf8'))}</style>`);
  html = html.replace(/<!--@js:([^>]+?)-->/g, (m, f) => `<script>\n${safeScript(js(fs.readFileSync(path.join(dir, f), 'utf8')))}</script>`);
  html = html.replace(/<!--@modules:([^>]+?)-->/g, (m, list) => `<script>\n${safeScript(js(`'use strict';\n${bundle(moduleList(list))}`))}</script>`);
  html = html.replace(/"@WORKER:([^"]+)"/g, (m, list) => safeScript(JSON.stringify(js(bundle(moduleList(list))))));
  html = html.replace(/@VERSION@/g, VERSION);
  // The inline script with VERSION and WORKER_SRC (a short classic script in the template).
  if (minify) html = html.replace(/<script>\n(const VERSION[\s\S]*?)<\/script>/, (m, code) => `<script>\n${safeScript(js(code))}</script>`);
  return html;
}

// [template, file, options]. The app is minified; its documented copy has the sources as they are.
export const PAGES = [
  ['app/index.html', `neomosh-v${VERSION}.html`, { minify: true }],
  ['app/index.html', `neomosh-v${VERSION}-documented.html`, { minify: false }],
  ['bench/bench.html', `neomosh-bench-v${VERSION}.html`, { minify: false }],
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  for (const [tpl, out, opts] of PAGES) {
    const html = buildPage(tpl, opts);
    fs.writeFileSync(path.join(dist, out), html);
    console.log(`dist/${out} (${(html.length / 1024).toFixed(0)} KB)`);
    if (out === PAGES[0][1]) {
      fs.writeFileSync(path.join(root, 'index.html'), html);
      console.log('index.html (the same as the minified app)');
    }
  }
}
