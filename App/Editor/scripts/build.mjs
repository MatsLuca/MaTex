// Baut src/main.ts → App/Sources/Shell/editor.bundle.js (eine Datei, eingecheckt; Xcode braucht kein Node).
import { build } from 'esbuild';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../../Sources/Shell/editor.bundle.js', import.meta.url));
const watch = process.argv.includes('--dev');
await build({
  entryPoints: [fileURLToPath(new URL('../src/main.ts', import.meta.url))],
  outfile: out,
  bundle: true,
  format: 'iife',
  // WKWebView auf macOS 14 = Safari 17.
  target: ['safari17'],
  minify: !watch,
  sourcemap: false,
  legalComments: 'eof',
  charset: 'utf8',
  logLevel: 'warning',
});
console.log('editor.bundle.js: ' + (statSync(out).size / 1024).toFixed(1) + ' KB → ' + out);
