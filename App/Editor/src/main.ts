// Einstieg des Bundles (App/Sources/Shell/editor.bundle.js): Editor auf #doc, window.EditorApp (Vertrag C), dann „bereit“.
import { schema, NODE_NAMES, MARK_NAMES } from './schema';
import { kern } from './kern';
import { erzeugeEditor } from './editor';
import { post } from './bridge-types';
import * as markdown from './markdown';

export const VERSION = '0.2.0-etappe2';
/** Zeitpunkt, an dem das Bundle zu laufen beginnt (für MATEX_ZEIT: Aufteilung des ersten Fensters). */
const T_BUNDLE = typeof performance !== 'undefined' ? performance.now() : 0;

const g = globalThis as Record<string, unknown>;
g.MaTexEditor = { schema, NODE_NAMES, MARK_NAMES, kern, markdown, VERSION };

const mount = typeof document !== 'undefined' ? document.getElementById('doc') : null;
if (mount) {
  const app = erzeugeEditor(mount);
  g.EditorApp = app;
  post({ t: 'bereit', zeit: typeof performance !== 'undefined' ? { origin: performance.timeOrigin, bundle: T_BUNDLE, jetzt: performance.now() } : undefined });
}
