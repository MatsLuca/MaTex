// Lädt marked + KaTeX + kern.js aus Kern/ in den globalen Kontext von Node (gleiche Dateien wie in der App).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const KERN_RESOURCES = fileURLToPath(new URL('../../../Kern/Sources/MaTexKern/Resources/', import.meta.url));

export function ladeKern() {
  if (!globalThis.MaTexKern) {
    for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) {
      vm.runInThisContext(readFileSync(KERN_RESOURCES + f, 'utf8'), { filename: f });
    }
  }
  return globalThis.MaTexKern;
}
