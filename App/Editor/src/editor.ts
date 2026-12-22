// Etappe 2: ProseMirror im WKWebView als Standard-Ansicht. Erfüllt Vertrag C (window.EditorApp, bridge-types.ts).
// Laden/Speichern ausschließlich über src/markdown (Etappe 1A): unveränderte Blöcke bleiben byte-gleich.
import { EditorState, Plugin, PluginKey, Selection, TextSelection, type Command, type Transaction } from 'prosemirror-state';
import { EditorView, Decoration, DecorationSet } from 'prosemirror-view';
import { Fragment, type Node as PMNode } from 'prosemirror-model';
import { history, undoDepth, redoDepth } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
import { gapCursor } from 'prosemirror-gapcursor';
import { dropCursor } from 'prosemirror-dropcursor';
import { schema } from './schema';
import { kern } from './kern';
import { loadMarkdown, saveMarkdown, isClean, rebaseline, type Baseline } from './markdown';
import { post, type EditorApp, type LoadOptions, type ApplyExternalOptions, type ApplyExternalResult, type FlushResult, type FlushOptions,
  type EditorCommand, type Theme, type Heading, type ReviewHunk } from './bridge-types';
import { befehl, tippregeln, tasten, atomareAuswahl, STANDARD, type Konvention } from './editor/befehle';
import { ansichten, type AnsichtUmfeld } from './editor/ansichten';
import { suchPlugin, suchSchluessel, findeAlle } from './editor/suche';
import { ueberschriftChip, linkFeld } from './editor/oberflaeche';
import { karteAusBaseline, karteGeschaetzt, zeilenZaehler, type ZeilenKarte } from './editor/zeilen';
import { Faul } from './nodes/faul';
import { matheAnsichten, formelPlugin, formelTippregeln, formelTasten, formelBefehl, feldHatFokus } from './nodes/math';
import { mermaidAnsicht } from './nodes/mermaid';
import { opakAnsichten, opakTasten, felderAbschliessen } from './nodes/opaque';
import { bildAnsicht, bildAblage } from './nodes/image';
import { einfuegen, rohEinsetzen } from './nodes/paste';
import { tabellenPlugins, tabellenAnsichten, tabelleEinfuegen } from './nodes/table';
import { Mapping } from 'prosemirror-transform';
import { ersetzungen, anwenden, haengeUm, ueberlappt } from './editor/extern';
import { reviewPlugin, reviewSchluessel, type Marke, type ReviewAktion } from './editor/review';
import { weicheUmbrueche, WEICH_EXTERN } from './editor/weich';
import { htmlLinks } from './editor/html-link';

const N = schema.nodes, M = schema.marks;
const LIB = 'matex-kern://app/';
/** Knoten, die atomar (nicht editierbar, mit Kern gerendert) gezeigt werden. Seit Etappe 3B keine mehr: Tabellen sind editierbar. */
export const ATOMAR = new Set<string>();
/** Mirror (Absturz-Sicherung): erste Änderung nach einer Pause sofort, bei Dauertippen höchstens alle SPIEGEL_MS. */
const SPIEGEL_MS = 250;

/** Anker-ID wie kern.js (slug + -1/-2 bei Dopplung). */
const slug = (t: string) => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

const istLeer = (d: PMNode) => d.childCount === 1 && d.firstChild!.type === N.paragraph && d.firstChild!.content.size === 0;

interface Hinweise { pruef: DecorationSet; blitz: DecorationSet }
const hinweisSchluessel = new PluginKey<Hinweise>('hinweise');

export function erzeugeEditor(mount: HTMLElement): EditorApp & { view: EditorView } {
  const leer = loadMarkdown('');
  let baseline: Baseline = leer.baseline;
  let geladen = '';            // zuletzt geladener bzw. gesicherter Datei-Text (Baseline-Stand)
  let konv: Konvention = STANDARD;
  let base = '';
  let rev = 0;
  let dirty = false;
  let nurLesen = false;        // Laden scheiterte: nichts serialisieren, Original bleibt
  let theme: Theme = 'auto';
  let gezeigt = false;
  let spiegelUhr: ReturnType<typeof setTimeout> | null = null;
  let letzterSpiegel = -Infinity;
  let gliederUhr: ReturnType<typeof setTimeout> | null = null;
  let letzterFlush: { rev: number; md: string } | null = null;
  let karteCache: { rev: number; k: ZeilenKarte } | null = null;
  let statusJSON = '';
  let gliederJSON = '';
  let koepfe: (Heading & { pos: number })[] = [];
  let aktuellID: string | null | undefined;
  let warteLaden: [string, LoadOptions] | null = null;
  // Etappe 4: Stand beim letzten Abholen (flushMarkdown) und alle Schritte seither – Swift mergt gegen diesen Stand;
  // was danach getippt wird, wird beim Anwenden der externen Änderung darüber abgebildet statt überschrieben.
  // Durchsicht R1: die letzten Abhol-Stände nach rev – läuft zwischen Merge-Abholen und applyExternal ein zweites Abholen
  // (⌘S, Review, zweiter Plattenabgleich), gilt weiter der Stand, gegen den Swift gemergt hat.
  const abholungen = new Map<number, { doc: PMNode; mapping: Mapping }>();
  const ABHOL_MAX = 8;
  let warteExtern: [string, ApplyExternalOptions] | null = null;   // während IME/Diktat zurückgestellt
  // Durchsicht R2: Seit wann eine externe Änderung 'stale' zurückkam und Swift sie noch neu mergt. Bis zum nächsten
  // applied/fallback (oder load) fehlt sie im Editor – flushMarkdown meldet dann externOffen, außer dem Abholen des Merges.
  let externStale: number | null = null;
  const STALE_MAX_MS = 30000;   // Obergrenze gegen einen hängenden Zustand (Swift-Kette abgebrochen)
  // Etappe 3A (Durchsicht): großes Dokument in zwei Schritten zeigen – erst die Blöcke der ersten Fensterhöhen, nach dem
  // ersten Bild der Rest. Alles, was das ganze Dokument liest (Sichern, Spiegel, Suche, Lesestelle …), holt ihn vorher nach.
  let rest: { doc: PMNode } | null = null;   // gezeigter Anfang, solange das Ganze noch nicht zerlegt ist
  let restUhr: ReturnType<typeof setTimeout> | null = null;
  let restBild: number | null = null;
  const laden = { start: 0, gerendert: 0, ganz: 0, bloecke: 0, gesamt: 0 };
  (globalThis as Record<string, unknown>).MaTexLaden = laden;

  const isDark = () => theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  let mermaidUhr: ReturnType<typeof setTimeout> | null = null;
  const mermaid = () => {
    if (mermaidUhr) return;
    mermaidUhr = setTimeout(() => {
      mermaidUhr = null;
      kern().renderMermaid(view.dom, { theme: isDark() ? 'dark' : 'default', libURL: LIB }).catch(() => {});
    }, 30);
  };

  // Etappe 3A: Formeln und Diagramme erst im Sichtbereich zeichnen
  const faul = new Faul();

  const umfeld: AnsichtUmfeld = {
    base: () => base,
    raw: n => { const e = baseline?.map.get(n); return e ? e.raw : null; },
    mermaid,
  };

  const link = linkFeld(href => oeffneZiel(href));
  // Etappe 3C: Bilder ablegen (Vertrag C saveImage/imageSaved), Einfügen, Quellfelder
  const bild = bildAblage(() => !nurLesen);

  function oeffneZiel(href: string) {
    if (href.startsWith('#')) { jump(href.slice(1)); return; }
    post({ t: 'link', href, cmd: true });
  }

  const hinweisPlugin = new Plugin<Hinweise>({
    key: hinweisSchluessel,
    state: {
      init: () => ({ pruef: DecorationSet.empty, blitz: DecorationSet.empty }),
      apply(tr, alt) {
        const m = tr.getMeta(hinweisSchluessel) as Partial<Hinweise> | undefined;
        const n = { pruef: alt.pruef.map(tr.mapping, tr.doc), blitz: alt.blitz.map(tr.mapping, tr.doc) };
        return m ? { ...n, ...m } : n;
      },
    },
    props: {
      decorations: s => {
        const h = hinweisSchluessel.getState(s)!;
        return h.pruef === DecorationSet.empty ? h.blitz : h.pruef.add(s.doc, h.blitz.find());
      },
    },
  });

  // Auswahl darf nicht in atomar gezeigte Blöcke rutschen (Pfeiltasten) – dann ganzen Block wählen.
  const atomPlugin = new Plugin({ appendTransaction: (_t, _a, s) => atomareAuswahl(s, ATOMAR) });

  // Format-Kürzel auch im Editor selbst (erste Probe 29.11.: ⌘B auf ein markiertes Wort wirkte nicht). Bisher band sie nur das
  // Menü (Vertrag C6); der Weg Taste → WKWebView → WebContent → zurück ans Menü kam aber nicht verlässlich an (auch ⌘Z blieb in
  // Etappe 4 über den echten Tastenweg ohne Wirkung). Jetzt erledigt der Editor die Taste und meldet sie als behandelt –
  // WebKit reicht sie dann nicht mehr ans Menü weiter, der Befehl läuft genau einmal. Gelingt er nicht (z. B. Formel ohne
  // Auswahl), geht die Taste wie bisher ans Menü (das piept).
  const perTaste = (cmd: EditorCommand, arg?: unknown): Command => () => app.exec(cmd, arg);
  function formatTasten(): Record<string, Command> {
    const k: Record<string, Command> = {
      'Mod-b': perTaste('bold'), 'Mod-i': perTaste('italic'), 'Shift-Mod-x': perTaste('strike'), 'Shift-Mod-c': perTaste('code'),
      'Mod-k': perTaste('link'), 'Mod-l': perTaste('mathInline'), 'Shift-Mod-l': perTaste('mathBlock'),
      'Alt-Mod-u': perTaste('bulletList'), 'Alt-Mod-o': perTaste('orderedList'), 'Alt-Mod-x': perTaste('taskList'),
      'Alt-Mod-b': perTaste('blockquote'), 'Alt-Mod-c': perTaste('codeBlock'), 'Alt-Mod-t': perTaste('table'),
      'Mod-z': perTaste('undo'), 'Shift-Mod-z': perTaste('redo'),
    };
    for (let n = 0; n <= 6; n++) k['Alt-Mod-' + n] = perTaste('heading', n);
    return k;
  }

  function plugins() {
    return [
      keymap(formatTasten()),  // ⌘B, ⌘I, ⌥⌘1 … wie im Format-Menü (vor allem anderen: Formel gewählt, Tabelle …)
      formelPlugin(faul),      // Formelfeld, Klick und Enter auf gewählter Formel vor allen Tasten (Etappe 3A)
      formelTasten(),          // Enter nach $$, \[, \begin{…}, Mermaid-Zaun
      formelTippregeln(),
      opakTasten(),           // Enter auf HTML/Fallback öffnet das Quellfeld (vor baseKeymap, Etappe 3C)
      einfuegen(bild, () => !nurLesen),
      bild.plugin,
      tippregeln(konv),
      ...tabellenPlugins(),   // Tab/Enter in Zellen vor der allgemeinen Keymap (Etappe 3B)
      keymap(tasten()),
      keymap(baseKeymap),
      history({ newGroupDelay: 600 }),
      gapCursor(),
      dropCursor({ color: 'var(--mk-accent)', width: 2 }),
      suchPlugin(ATOMAR),
      ueberschriftChip(),
      link.plugin,
      hinweisPlugin,
      reviewPlugin(reviewAktion),
      htmlLinks(),            // Text zwischen <a href> und </a> als Link zeigen
      ...weicheUmbrueche(),   // weiche Umbrüche als Leerzeichen zeigen, '\n' vor WebKits NBSP-Ausgleich schützen (Etappe 5)
      atomPlugin,
    ];
  }

  const view: EditorView = new EditorView({ mount }, {
    state: EditorState.create({ doc: leer.doc }),
    nodeViews: { ...ansichten(umfeld), ...opakAnsichten(umfeld), image: bildAnsicht(umfeld), ...tabellenAnsichten(),
      ...matheAnsichten(faul), ...mermaidAnsicht(faul, mermaid) },
    attributes: (s: EditorState) => ({ spellcheck: 'true', class: istLeer(s.doc) ? 'mk leer' : 'mk', 'aria-label': 'Dokument' }),
    editable: () => !nurLesen,
    dispatchTransaction(tr: Transaction) {
      const st = view.state.apply(tr);
      view.updateState(st);
      if (tr.docChanged) {
        for (const a of abholungen.values()) a.mapping.appendMapping(tr.mapping);
        rev++;
        dirty = !isClean(st.doc, baseline);
        planeSpiegel();
        planeGliederung();
        const q = suchSchluessel.getState(st);
        if (q && q.q) post({ t: 'treffer', n: q.treffer.length, i: q.cur + 1 });
      }
      meldeStatus();
    },
    handleDOMEvents: {
      // Eingabe, solange nur der Anfang zerlegt ist: erst das Ganze holen (sonst könnte ganz() den Anfang ersetzen müssen)
      keydown() { ganz(); return false; },
      beforeinput() { ganz(); return false; },
      compositionstart() { ganz(); post({ t: 'eingabe', laeuft: true }); return false; },
      paste() { ganz(); return false; },
      drop() { ganz(); return false; },
      cut() { ganz(); return false; },
      mousedown(v, e) {
        const a = (e.target as HTMLElement).closest?.('a[href], .html-link') as HTMLElement | null;
        if (!a || !e.metaKey || !v.dom.contains(a)) return false;
        e.preventDefault();
        oeffneZiel(linkZiel(v, a));
        return true;
      },
      click(v, e) {
        // Links im Editor nie per WebKit navigieren lassen (⌘-Klick öffnet über mousedown)
        if ((e.target as HTMLElement).closest?.('a[href]') && v.dom.contains(e.target as Node)) e.preventDefault();
        return false;
      },
      blur() { if (spiegelUhr) { clearTimeout(spiegelUhr); spiegelUhr = null; spiegeln(); } return false; },
      compositionend() {
        setTimeout(() => {
          if (view.composing) return;
          if (warteLaden) { const [md, o] = warteLaden; warteLaden = null; load(md, o); }
          externNachholen();
          post({ t: 'eingabe', laeuft: false });
        }, 0);
        return false;
      },
    },
  });

  // Esc hat den Schreibcursor ausgeblendet (escRaus): Tippen setzt ihn wieder an die alte Stelle (Klick ohnehin).
  // Nur wenn gar nichts den Fokus hat – Felder (Formel, Link, Suche …) bleiben unberührt, ⌘-Kürzel auch.
  if (typeof document !== 'undefined') document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.isComposing || nurLesen) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== document.documentElement) return;
    if (e.key.length === 1 || /^(Enter|Backspace|Delete|Tab|Arrow(Left|Right|Up|Down))$/.test(e.key)) view.focus();
  });

  /** Ziel eines angeklickten Links: Markdown-Ziel aus dem Link-Mark, sonst das (vom Kern aufgelöste) DOM-Ziel. */
  function linkZiel(v: EditorView, a: HTMLElement): string {
    if (a.dataset.href) return a.dataset.href;
    try {
      const pos = v.posAtDOM(a, 0);
      const n = v.state.doc.nodeAt(pos);
      const m = n && M.link.isInSet(n.marks);
      if (m) return String(m.attrs.href || '');
    } catch { /* Link in einem atomaren Block */ }
    return a.getAttribute('href') || '';
  }

  // ---------------------------------------------------------------- Status, Spiegel, Gliederung

  function meldeStatus(immer = false) {
    const s = { dirty, canUndo: undoDepth(view.state) > 0, canRedo: redoDepth(view.state) > 0, rev };
    const j = JSON.stringify(s);
    if (!immer && j === statusJSON) return;
    statusJSON = j;
    post({ t: 'status', ...s });
  }

  function planeSpiegel() {
    // Drosseln statt Entprellen: auch beim Dauertippen ist der Spiegel nie älter als SPIEGEL_MS.
    if (spiegelUhr) return;
    const warte = Math.max(0, SPIEGEL_MS - (performance.now() - letzterSpiegel));
    spiegelUhr = setTimeout(() => { spiegelUhr = null; spiegeln(); }, warte);
  }

  /** Schnitt für den ersten Schritt: Anfang einer Zeile nach einer Leerzeile, außerhalb von Front Matter, Code-Zaun,
   *  `$$`-Block und HTML-Kommentar, die Zeile selbst nicht eingerückt (kein Listen-/Code-Fortsatz). Etwa drei Fensterhöhen
   *  (24 px je Zeile, lange Zeilen umbrechen bei ~100 Zeichen, mindestens 200 Zeilen). -1: Teilen lohnt nicht (unter 1200
   *  Zeilen oder weniger als 600 danach). Passt der Schnitt doch nicht (z. B. Link-Definition weiter unten), richtet ganz() es. */
  // Etappe 5: Schwellen gesenkt (vorher 1200 / 200 / 600). Eine Mitschrift mit 457 Zeilen (K2, 15 Tabellen) brauchte in
  // weiteren Fenstern 136–143 ms (Ziel < 120 ms); der erste Schritt kostet im kalten WebContent-Prozess fast nur seine Länge.
  const ZWEI_AB = 300, ERSTE_MIN = 120, REST_MIN = 100;
  function schnitt(md: string): number {
    let zeilen = 0;
    for (let i = md.indexOf('\n'); i >= 0; i = md.indexOf('\n', i + 1)) zeilen++;
    if (zeilen < ZWEI_AB) return -1;
    const ziel = Math.max(ERSTE_MIN, (3 * (typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 900)) / 24);
    let pos = 0, z = 0, n = 0, leerDavor = false, zaun: string | null = null, dollar = false, kommentar = false, front = false;
    while (pos < md.length) {
      const e = md.indexOf('\n', pos);
      const ende = e < 0 ? md.length : e;
      let zeile = md.slice(pos, ende).replace(/\r$/, '');
      if (n === 0 && zeile.charCodeAt(0) === 0xfeff) zeile = zeile.slice(1);
      if (n === 0 && /^---\s*$/.test(zeile)) front = true;
      else if (z >= ziel && leerDavor && !zaun && !dollar && !kommentar && !front && zeile !== '' && !/^\s/.test(zeile))
        return zeilen - n < REST_MIN ? -1 : pos;
      else if (front) { if (/^(---|\.\.\.)\s*$/.test(zeile)) front = false; }
      else if (zaun) { if (new RegExp('^ {0,3}' + zaun[0] + '{' + zaun.length + ',}\\s*$').test(zeile)) zaun = null; }
      else {
        const m = /^ {0,3}(\x60{3,}|~{3,})/.exec(zeile);
        if (m) zaun = m[1];
        else {
          if ((zeile.split('$$').length - 1) % 2) dollar = !dollar;
          const k = zeile.lastIndexOf('<!--');
          if (k >= 0 && zeile.indexOf('-->', k) < 0) kommentar = true;
          else if (kommentar && zeile.includes('-->')) kommentar = false;
        }
      }
      leerDavor = zeile.trim() === '';
      z += 1 + Math.floor(zeile.length / 100);
      n++;
      pos = ende + 1;
    }
    return -1;
  }

  function restVerwerfen() {
    rest = null;
    if (restUhr) { clearTimeout(restUhr); restUhr = null; }
    if (restBild !== null) { cancelAnimationFrame(restBild); restBild = null; }
  }

  /** Zweiter Schritt: ganzes Dokument zerlegen. Blöcke des Anfangs, die gleich herauskommen, bleiben die gezeigten Knoten
   *  (Baseline wird auf sie umgehängt: sauber, Bearbeitungen darin zählen); ab dem ersten abweichenden Block (Schnitt passte
   *  nicht) bzw. ab dem Ende kommt der Rest. Ohne Verlauf und ohne appendTransaction (prosemirror-tables würde sonst ungleich
   *  lange Tabellenzeilen auffüllen und das Dokument „bearbeitet“ machen). */
  function ganz() {
    if (!rest) return;
    const alt = rest.doc;
    restVerwerfen();
    let L: ReturnType<typeof loadMarkdown>;
    try { L = loadMarkdown(geladen); } catch { load(geladen, { base, reset: true, ganz: true } as LoadOptions); return; }
    const voll = L.doc, cur = view.state.doc, n = alt.childCount;
    let k = 0;
    while (k < n && k < voll.childCount && alt.child(k).eq(voll.child(k))) k++;
    const haeng = (a: PMNode, b: PMNode) => {
      L.baseline.umhaengen(a, b);
      if (!a.isTextblock && !a.isAtom) for (let i = 0; i < a.childCount; i++) haeng(a.child(i), b.child(i));
    };
    for (let i = 0; i < k; i++) haeng(voll.child(i), alt.child(i));
    let von: number;
    if (k === n) von = cur.content.size;
    else if (cur === alt) { von = 0; for (let i = 0; i < k; i++) von += alt.child(i).nodeSize; }
    else { console.warn('ganz: Anfang bearbeitet und Schnitt passte nicht – neu aus dem ganzen Dokument'); k = 0; von = 0; }
    const kids: PMNode[] = [];
    for (let i = k; i < voll.childCount; i++) kids.push(voll.child(i));
    baseline = L.baseline;
    const kv = { bulletMarker: L.meta.bulletMarker, codeFence: L.meta.codeFence };
    const neuKonv = kv.bulletMarker !== konv.bulletMarker || kv.codeFence !== konv.codeFence;
    konv = kv;
    const tr = view.state.tr.replaceWith(von, cur.content.size, kids).setMeta('addToHistory', false);
    let st = (view.state as unknown as { applyInner(t: Transaction): EditorState }).applyInner(tr);
    if (neuKonv) st = st.reconfigure({ plugins: plugins() });
    view.updateState(st);
    dirty = !isClean(view.state.doc, baseline);
    karteCache = null;
    laden.ganz = performance.now();
    laden.gesamt = voll.childCount;
    meldeGliederung(true);
    mermaid();
    meldeStatus();
  }

  /** Nach dem ersten Bild nachladen (requestAnimationFrame, dann neue Aufgabe); Rückfall, falls kein Bild kommt
   *  (verdecktes Fenster zeichnet nicht). */
  function planeRest() {
    // Mitten in einer Texteingabe (IME, Diktat) nicht umbauen: kurz danach noch einmal
    const los = () => { if (!rest) return; if (view.composing) { restUhr = setTimeout(los, 50); return; } ganz(); };
    restUhr = setTimeout(los, 150);
    if (typeof requestAnimationFrame === 'function') restBild = requestAnimationFrame(() => { restBild = null; setTimeout(los, 0); });
  }

  /** Datei-Text des aktuellen Stands. Sauber → exakt der geladene Text (keine Serialisierung). */
  function serialisieren(): { text: string; ok: boolean; problems: { ok: boolean; reason?: string; blockIndex?: number; outMd?: string }[] } {
    ganz();
    if (nurLesen || !dirty) return { text: geladen, ok: true, problems: [] };
    const r = saveMarkdown(view.state.doc, baseline);
    return { text: r.text, ok: r.ok, problems: r.problems as any };
  }

  /** Noch nicht gelesene DOM-Änderungen (letzter Anschlag) in den Zustand holen, bevor serialisiert wird. */
  function domLesen() {
    try { (view as unknown as { domObserver: { flush(): void } }).domObserver.flush(); } catch (e) { console.error('domObserver', e); }
  }

  /** Nach 'stale', bis Swifts Neu-Merge angewandt ist: der Editor-Stand ohne die externe Änderung ist kein Dokumentstand. */
  function externFehlt(): boolean { return externStale !== null && performance.now() - externStale < STALE_MAX_MS; }

  function spiegeln() {
    // Durchsicht R2: kein Spiegel ohne die 'stale' zurückgekommene Änderung (er würde sie in Swift überschreiben)
    if (externFehlt()) return;
    domLesen();
    letzterSpiegel = performance.now();
    try {
      const r = serialisieren();
      if (r.ok) post({ t: 'mirror', md: r.text, rev });
    } catch (e) { console.error('mirror', e); }
  }

  function pruefMarken(r: ReturnType<typeof serialisieren>) {
    const d: Decoration[] = [];
    if (!r.ok) {
      const kinder: { pos: number; n: PMNode }[] = [];
      view.state.doc.forEach((n, pos) => { if (n.type !== N.frontmatter) kinder.push({ pos, n }); });
      for (const p of r.problems) {
        if (p.ok) continue;
        const k = typeof p.blockIndex === 'number' ? kinder[p.blockIndex] : undefined;
        if (k) d.push(Decoration.node(k.pos, k.pos + k.n.nodeSize, { class: 'pruef-fehler', title: 'Nicht sicher speicherbar: ' + (p.reason || '') + ' – In Quelle prüfen (⌘E)' }));
        post({ t: 'verifyError', block: p.blockIndex ?? -1, reason: String(p.reason || ''), md: String(p.outMd || '') });
      }
    }
    view.dispatch(view.state.tr.setMeta(hinweisSchluessel, { pruef: DecorationSet.create(view.state.doc, d) }).setMeta('addToHistory', false));
  }

  function planeGliederung() {
    if (gliederUhr) clearTimeout(gliederUhr);
    gliederUhr = setTimeout(() => { gliederUhr = null; meldeGliederung(); }, 150);
  }

  function sammleKoepfe(): (Heading & { pos: number })[] {
    const used: Record<string, number> = {};
    const out: (Heading & { pos: number })[] = [];
    const k = karteCache && karteCache.rev === rev ? karteCache.k : null;
    view.state.doc.descendants((n, pos) => {
      if (n.type === N.heading) {
        const text = n.textContent.trim();
        let id = slug(text) || 'abschnitt';
        if (used[id] !== undefined) id += '-' + (++used[id]); else used[id] = 0;
        const i = view.state.doc.resolve(pos).index(0);
        out.push({ level: n.attrs.level, text, id, line: k && k[i] ? k[i].l : 0, pos });
        return false;
      }
      if (ATOMAR.has(n.type.name) || n.isTextblock || n.isAtom) return false;
      return true;
    });
    return out;
  }

  function meldeGliederung(immer = false) {
    koepfe = sammleKoepfe();
    const j = JSON.stringify(koepfe.map(h => [h.level, h.text, h.id]));
    if (immer || j !== gliederJSON) {
      gliederJSON = j;
      post({ t: 'gliederung', h: koepfe.map(({ level, text, id, line }) => ({ level, text, id, line })) });
    }
    aktuellID = undefined;
    verfolgeKopf();
  }

  let tickt = false;
  function verfolgeKopf() {
    tickt = false;
    let id: string | null = null;
    for (const h of koepfe) {
      const d = view.nodeDOM(h.pos) as HTMLElement | null;
      if (!d || !d.getBoundingClientRect) continue;
      if (d.getBoundingClientRect().top <= 90) id = h.id; else break;
    }
    if (id !== aktuellID) { aktuellID = id; post({ t: 'aktuell', id }); }
  }
  // Lesestelle nach Scroll-Pause an Swift (Ergänzung C8): nach einem WebContent-Absturz geht es dort weiter.
  let stelleUhr: ReturnType<typeof setTimeout> | null = null;
  addEventListener('scroll', () => {
    if (!tickt) { tickt = true; requestAnimationFrame(verfolgeKopf); }
    if (stelleUhr) clearTimeout(stelleUhr);
    stelleUhr = setTimeout(() => { stelleUhr = null; try { post({ t: 'lesestelle', pos: topPos() }); } catch { /* egal */ } }, 400);
  }, { passive: true });

  // ---------------------------------------------------------------- Lesestelle (⌘E) – wie app.js topPos/scrollToPos

  function bloecke(): HTMLElement[] {
    const out: HTMLElement[] = [];
    view.state.doc.forEach((_n, pos) => { out.push(view.nodeDOM(pos) as HTMLElement); });
    return out;
  }

  function karte(): ZeilenKarte {
    ganz();
    if (karteCache && karteCache.rev === rev) return karteCache.k;
    const doc = view.state.doc;
    let k: ZeilenKarte | null = dirty ? null : karteAusBaseline(doc, baseline);
    if (!k) {
      try { const r = serialisieren(); k = karteAusBaseline(doc, loadMarkdown(r.text).baseline); } catch { k = null; }
    }
    if (!k) k = karteGeschaetzt(doc, geladen.split('\n').length);
    karteCache = { rev, k };
    return k;
  }

  /** Erster Block, dessen Unterkante unter dem oberen Rand liegt (Blöcke stehen untereinander → Binärsuche). */
  function obersterBlock(doms: HTMLElement[]): number {
    let lo = 0, hi = doms.length - 1, hit = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      const r = doms[m]?.getBoundingClientRect?.();
      if (r && r.bottom > 0) { hit = m; hi = m - 1; } else lo = m + 1;
    }
    return hit;
  }

  function topPos(): number {
    const doms = bloecke();
    const i = obersterBlock(doms);
    if (i < 0) return 1;
    const k = karte()[i];
    if (!k) return 1;
    const r = doms[i].getBoundingClientRect();
    const f = r.height > 0 ? Math.min(1, Math.max(0, -r.top / r.height)) : 0;
    return k.l + f * (k.e - k.l + 1);
  }

  function scrollToPos(p: number) {
    const k = karte(), doms = bloecke();
    let hit = -1;
    for (let i = 0; i < k.length; i++) { if (k[i].l <= Math.floor(p)) hit = i; else break; }
    if (hit < 0) hit = 0;
    const d = doms[hit];
    if (!d || !d.getBoundingClientRect) return;
    const { l, e } = k[hit];
    const f = Math.min(1, Math.max(0, (p - l) / (e - l + 1)));
    const r = d.getBoundingClientRect();
    scrollTo(0, Math.max(0, r.top + scrollY + f * r.height));
  }

  /** Lesestelle für Neuladen ohne Dateiwechsel: Index des obersten Blocks + Abstand. */
  function obenAnker(): { i: number; off: number } | null {
    const doms = bloecke();
    const i = obersterBlock(doms);
    return i < 0 ? null : { i, off: doms[i].getBoundingClientRect().top };
  }

  function blitz(pos: number) {
    const n = view.state.doc.nodeAt(pos);
    if (!n) return;
    const set = DecorationSet.create(view.state.doc, [Decoration.node(pos, pos + n.nodeSize, { class: 'neu' })]);
    view.dispatch(view.state.tr.setMeta(hinweisSchluessel, { blitz: set }).setMeta('addToHistory', false));
    setTimeout(() => view.dispatch(view.state.tr.setMeta(hinweisSchluessel, { blitz: DecorationSet.empty }).setMeta('addToHistory', false)), 2400);
  }

  function jump(id: string): boolean {
    let d = id;
    try { d = decodeURIComponent(id); } catch { /* roh lassen */ }
    if (!koepfe.length) koepfe = sammleKoepfe();
    const h = koepfe.find(x => x.id === d) || koepfe.find(x => x.id === d.toLowerCase()) || koepfe.find(x => x.id === id);
    if (!h) return false;
    const dom = view.nodeDOM(h.pos) as HTMLElement | null;
    if (!dom) return false;
    scrollTo({ top: Math.max(0, dom.getBoundingClientRect().top + scrollY - 28), behavior: 'auto' });
    blitz(h.pos);
    return true;
  }

  // ---------------------------------------------------------------- Laden

  function load(md: string, o: LoadOptions) {
    if (view.composing) { warteLaden = [md, o]; return; }
    const t0 = performance.now();
    restVerwerfen();
    if (o.base !== undefined) base = o.base;
    if (o.theme) setTheme(o.theme);
    if (o.reset) gezeigt = false;
    if (gezeigt && !o.reset && md === geladen && !dirty) {
      post({ t: 'gerendert', ms: 0, blocks: view.state.doc.childCount });
      return;
    }
    const anker = gezeigt ? obenAnker() : null;
    let doc: PMNode;
    // Großes Dokument ohne Sprungziel: erst den Anfang zerlegen und zeigen, das Ganze nach dem ersten Bild (ganz())
    const q = suchSchluessel.getState(view.state)?.q || '';
    const s = !anker && !o.anchor && !(o.line && o.line > 1) && !q && !(o as { ganz?: boolean }).ganz ? schnitt(md) : -1;
    let teil = false;
    try {
      let L: ReturnType<typeof loadMarkdown> | null = null;
      if (s > 0) { try { L = loadMarkdown(md.slice(0, s)); teil = true; } catch { L = null; } }
      if (!L) L = loadMarkdown(md);
      baseline = L.baseline; doc = L.doc; nurLesen = false;
      konv = { bulletMarker: L.meta.bulletMarker, codeFence: L.meta.codeFence };
    } catch (e) {
      // Notbremse: Datei unverändert als Kern-Rendering zeigen, nichts bearbeitbar, nichts serialisiert
      console.error('load', e);
      const L = loadMarkdown('');
      baseline = L.baseline; nurLesen = true;
      doc = N.doc.create(null, [N.raw_markdown_fallback.create({ raw: md, reason: String(e) })]);
      teil = false;
    }
    geladen = md; rev++; dirty = false; letzterFlush = null; karteCache = null; abholungen.clear(); externStale = null;
    if (warteExtern) { warteExtern = null; post({ t: 'externNachgeholt', status: 'ersetzt', rev }); }
    if (spiegelUhr) { clearTimeout(spiegelUhr); spiegelUhr = null; }
    // Cursor an den Anfang des ersten Textblocks, nicht als Knotenauswahl auf Front Matter oder Formel
    const zeig = doc;
    const start = Selection.findFrom(zeig.resolve(0), 1, true) ?? Selection.atStart(zeig);
    view.updateState(EditorState.create({ doc: zeig, plugins: plugins(), selection: start }));
    view.setProps({ editable: () => !nurLesen });
    if (anker) {
      const d = bloecke()[Math.min(anker.i, view.state.doc.childCount - 1)];
      if (d && d.getBoundingClientRect) scrollBy(0, d.getBoundingClientRect().top - anker.off);
    } else if (o.anchor && jump(o.anchor)) { /* gesprungen */ }
    else if (o.line) scrollToPos(o.line);
    else scrollTo(0, 0);
    gezeigt = true;
    if (q) find(q, true);
    if (!teil) meldeGliederung(true);
    meldeStatus(true);
    mermaid();
    const ms = Math.round((performance.now() - t0) * 10) / 10;
    Object.assign(laden, { start: t0, gerendert: performance.now(), ganz: teil ? 0 : performance.now(), bloecke: zeig.childCount, gesamt: teil ? 0 : doc.childCount });
    if (teil) { rest = { doc: view.state.doc }; planeRest(); }
    post({ t: 'gerendert', ms, blocks: doc.childCount });
  }

  // ---------------------------------------------------------------- Externe Änderungen (Etappe 4)

  /** Lesestelle für das Anwenden: Position des obersten sichtbaren Blocks und sein Abstand zum Fensterrand. */
  function obenPos(): { pos: number; top: number } | null {
    const doms = bloecke();
    const i = obersterBlock(doms);
    if (i < 0 || !doms[i]?.getBoundingClientRect) return null;
    let pos = 0;
    for (let k = 0; k < i; k++) pos += view.state.doc.child(k).nodeSize;
    return { pos, top: doms[i].getBoundingClientRect().top };
  }

  const OBJ = String.fromCharCode(0xfffc);
  /** Text um den Cursor (im Textblock, Atome als ein Zeichen) – um ihn nach einer großen Ersetzung wiederzufinden. */
  function cursorMerken(): { vor: string; nach: string } | null {
    const s = view.state.selection;
    if (!s.empty || !s.$head.parent.isTextblock) return null;
    const p = s.$head.parent, o = s.$head.parentOffset;
    return { vor: p.textBetween(Math.max(0, o - 16), o, undefined, OBJ), nach: p.textBetween(o, Math.min(p.content.size, o + 16), undefined, OBJ) };
  }
  /** Steht der Cursor nach dem Anwenden nicht mehr im selben Text (sein Block wurde als Ganzes ersetzt, z. B. Liste
   *  geteilt), dort hin, wo derselbe Text am nächsten steht. */
  function cursorWiederfinden(m: { vor: string; nach: string } | null) {
    if (!m || m.vor.length + m.nach.length < 6) return;
    const jetzt = cursorMerken();
    if (jetzt && jetzt.vor.endsWith(m.vor.slice(-8)) && jetzt.nach.startsWith(m.nach.slice(0, 8))) return;
    const h = view.state.selection.head, muster = m.vor + m.nach;
    let best = -1;
    view.state.doc.descendants((n, pos) => {
      if (!n.isTextblock) return true;
      const t = n.textBetween(0, n.content.size, undefined, OBJ);
      for (let i = t.indexOf(muster); i >= 0; i = t.indexOf(muster, i + 1)) {
        const p = pos + 1 + i + m.vor.length;
        if (best < 0 || Math.abs(p - h) < Math.abs(best - h)) best = p;
      }
      return false;
    });
    if (best >= 0) view.updateState(view.state.apply(view.state.tr.setSelection(TextSelection.create(view.state.doc, best)).setMeta('addToHistory', false)));
  }

  /** Zurückgestellte externe Änderung jetzt anwenden und Swift das Ergebnis melden (Durchsicht R1: bei 'stale' mergt Swift
   *  neu, statt die Änderung als angewandt anzunehmen). */
  function externNachholen(): ApplyExternalResult['status'] | null {
    if (!warteExtern) return null;
    const [m, o] = warteExtern; warteExtern = null;
    const r = externMerken(m, o);
    post({ t: 'externNachgeholt', status: r.status as 'applied' | 'fallback' | 'stale', rev: r.rev });
    return r.status;
  }

  /** externAnwenden und 'stale' festhalten (Durchsicht R2): bis applied/fallback fehlt die Änderung im Editor. */
  function externMerken(md: string, o: ApplyExternalOptions): ApplyExternalResult {
    const r = externAnwenden(md, o);
    externStale = r.status === 'stale' ? performance.now() : null;
    return r;
  }

  /** Externen Stand md minimal übernehmen (Szene 11): Cursor, NodeViews und Rückgängig bleiben. Danach gilt md als
   *  geladener Stand (Baseline, flush liefert md byte-genau, solange nichts getippt wird). */
  function externAnwenden(md: string, o: ApplyExternalOptions): ApplyExternalResult {
    if (nurLesen) { load(md, { base }); return { status: 'fallback', rev }; }
    if (md === geladen && !dirty) { if (o.hunks) setzeReview(o.hunks); return { status: 'applied', rev }; }
    let L: ReturnType<typeof loadMarkdown>;
    try { L = loadMarkdown(md); } catch { load(md, { base }); return { status: 'fallback', rev }; }
    const neu = L.doc, cur = view.state.doc;
    // Swift hat gegen einen abgeholten Stand gemergt: seither Getipptes wird über die Schritte abgebildet. Ist der Stand
    // unbekannt und seither etwas geschehen, nicht still gegen den aktuellen Stand vergleichen (Getipptes ginge verloren).
    const bekannt = typeof o.basisRev === 'number' ? abholungen.get(o.basisRev) : undefined;
    if (typeof o.basisRev === 'number' && !bekannt && o.basisRev !== rev) return { status: 'stale', rev };
    const bezug = bekannt && bekannt.doc !== cur ? bekannt : null;
    const liste = ersetzungen(bezug ? bezug.doc : cur, neu);
    // Seit dem Abholen Getipptes läge in einer ersetzten Stelle: nicht überschreiben, Swift mergt mit dem neuen Stand neu
    if (bezug && ueberlappt(bezug.doc, cur, liste, bezug.mapping)) return { status: 'stale', rev };
    const anker = obenPos();
    const merk = cursorMerken();
    let tr = view.state.tr;
    let stellen = anwenden(tr, liste, bezug?.mapping);
    // Mit Bezug kein Rückfall gegen cur: der machte aus dem jetzigen Stand den Swift-Merge, seit dem Abholen Getipptes
    // ginge still verloren. Swift mergt neu.
    if (!stellen && bezug) return { status: 'stale', rev };
    if (!stellen) { tr = view.state.tr; stellen = anwenden(tr, ersetzungen(cur, neu)); }
    if (!stellen) { tr = view.state.tr.replaceWith(0, cur.content.size, neu.content); stellen = []; }
    if (!tr.docChanged && !bezug && !cur.eq(neu)) { load(md, { base }); return { status: 'fallback', rev }; }
    // Ungespeichert: der eigene Verlauf bleibt und wird über die externen Schritte gelegt; historie: als eigener Schritt (Quelle, „Extern übernehmen“)
    tr.setMeta('addToHistory', !!o.historie).setMeta(WEICH_EXTERN, true);   // NBSP der Änderung ist gewollt
    if (stellen.length && !o.historie) tr.setMeta(reviewSchluessel, { stellen });
    // Ohne Filter und appendTransaction: der Baum kommt frisch aus dem Parser (Tabellen-Schutz würde sonst eingreifen)
    const st = (view.state as unknown as { applyInner(t: typeof tr): EditorState }).applyInner(tr);
    const kv = { bulletMarker: L.meta.bulletMarker, codeFence: L.meta.codeFence };
    const neuKonv = kv.bulletMarker !== konv.bulletMarker || kv.codeFence !== konv.codeFence;
    konv = kv;
    view.updateState(neuKonv ? st.reconfigure({ plugins: plugins() }) : st);
    cursorWiederfinden(merk);
    haengeUm(L.baseline, neu, view.state.doc);
    baseline = L.baseline;
    geladen = md; rev++; letzterFlush = null; karteCache = null; abholungen.clear();
    dirty = !isClean(view.state.doc, baseline);
    if (!bezug && !dirty && !view.state.doc.eq(neu)) console.warn('applyExternal: Baum weicht vom geladenen Stand ab');
    if (anker) {
      const p = Math.min(tr.mapping.map(anker.pos, 1), view.state.doc.content.size);
      const $p = view.state.doc.resolve(p);
      const i = Math.min($p.index(0), view.state.doc.childCount - 1);
      const d = bloecke()[i];
      if (d && d.getBoundingClientRect) { const dy = d.getBoundingClientRect().top - anker.top; if (dy) scrollBy(0, dy); }
    }
    if (dirty) planeSpiegel();
    planeGliederung();
    mermaid();
    meldeStatus(true);
    if (o.hunks) setzeReview(o.hunks, bezug || dirty ? undefined : baseline);
    return { status: 'applied', rev };
  }

  /** Hunks (Offsets im LF-Markdown) → markierte Blöcke; in Listen der obersten Ebene nur die betroffenen Punkte.
   *  Überlappende Hunks werden eine Marke. ref: Baseline, die genau zum aktuellen Baum gehört (nach applyExternal). */
  function setzeReview(hunks: ReviewHunk[], ref?: Baseline) {
    if (!hunks.length) { view.dispatch(view.state.tr.setMeta(reviewSchluessel, { setzen: [] }).setMeta('addToHistory', false)); return; }
    let B: Baseline;
    try { B = ref ?? (dirty ? loadMarkdown(serialisieren().text).baseline : baseline); } catch { return; }
    const text = B.src, doc = view.state.doc;
    const zz = zeilenZaehler(text);
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    const zeilenEnde = (l: number) => (l < starts.length ? starts[l] : text.length);   // Ende der Zeile l (1-basiert) samt Umbruch
    // Einheiten: Top-Level-Blöcke bzw. Punkte von Top-Level-Listen, je mit Zeilen [l, e], Position und Behälter
    type Einheit = { l: number; e: number; pos: number; size: number; liste: number };
    const einheiten: Einheit[] = [];
    const es = B.root.entries;
    let k = 0, letzte = 0;
    doc.forEach((n, pos, i) => {
      if (i === 0 && n.type === N.frontmatter) {
        const fl = Math.max(1, (B.frontRaw ?? '').split('\n').length - 1);
        einheiten.push({ l: 1, e: fl, pos, size: n.nodeSize, liste: -1 }); letzte = fl; return;
      }
      const leer = (x: PMNode) => x.type === N.paragraph && x.content.size === 0;
      if (leer(n) && !(k < es.length && leer(es[k].origNode))) return;
      const e = es[k++];
      if (!e || e.from < 0) return;
      const l = zz(e.from), en = Math.max(l, zz(Math.max(e.from, e.to - 1)));
      letzte = en;
      const items = e.kids?.entries;
      if ((n.type === N.bullet_list || n.type === N.ordered_list) && items && items.length === n.childCount && items.every(x => x.from >= 0)) {
        let p = pos + 1;
        n.forEach((it, _o, j) => {
          const il = zz(items[j].from), ie = Math.max(il, zz(Math.max(items[j].from, items[j].to - 1)));
          einheiten.push({ l: il, e: ie, pos: p, size: it.nodeSize, liste: pos });
          p += it.nodeSize;
        });
      } else einheiten.push({ l, e: en, pos, size: n.nodeSize, liste: -1 });
    });
    void letzte;
    type G = { ids: string[]; i0: number; i1: number; hs: ReviewHunk[]; geloescht: boolean };
    const gruppen: G[] = [];
    for (const h of [...hunks].sort((a, b) => a.from - b.from)) {
      const lv = zz(h.from), lb = h.to > h.from ? zz(h.to - 1) : lv;
      let i0 = -1, i1 = -1;
      for (let i = 0; i < einheiten.length; i++) if (einheiten[i].l <= lb && einheiten[i].e >= lv) { if (i0 < 0) i0 = i; i1 = i; }
      if (i0 < 0) { i0 = einheiten.findIndex(x => x.l > lb); if (i0 < 0) i0 = einheiten.length - 1; i1 = i0; }
      if (i0 < 0) continue;
      // eine Marke bleibt in einem Behälter (Liste oder oberste Ebene)
      while (i1 > i0 && einheiten[i1].liste !== einheiten[i0].liste) i1--;
      const g = gruppen[gruppen.length - 1];
      if (g && i0 <= g.i1 && einheiten[i0].liste === einheiten[g.i0].liste) {
        g.i1 = Math.max(g.i1, i1); g.ids.push(h.id); g.hs.push(h); g.geloescht = g.geloescht && h.to <= h.from;
      } else gruppen.push({ ids: [h.id], i0, i1, hs: [h], geloescht: h.to <= h.from });
    }
    const marken: Marke[] = gruppen.map(g => {
      const a = einheiten[g.i0], z = einheiten[g.i1];
      let sv = starts[a.l - 1] ?? 0, sb = zeilenEnde(z.e);
      for (const h of g.hs) { sv = Math.min(sv, h.from); sb = Math.max(sb, h.to); }
      let alt = text.slice(sv, sb);
      for (const h of [...g.hs].reverse()) alt = alt.slice(0, h.from - sv) + h.oldRaw.replace(/\r\n?/g, '\n') + alt.slice(h.to - sv);
      // Platz unter der Marke nur, wenn der Cursor davor steht: sonst spränge die Zeile, in der getippt wird (Abschluss-Durchsicht)
      return { ids: g.ids, von: a.pos, bis: z.pos + z.size, geloescht: g.geloescht, alt, liste: a.liste >= 0, platz: view.state.selection.head < a.pos };
    });
    view.dispatch(view.state.tr.setMeta(reviewSchluessel, { setzen: marken }).setMeta('addToHistory', false));
  }

  /** Knopf an einer Marke: Behalten = nur Markierung weg; Zurücknehmen = Blöcke durch den alten Quelltext ersetzen
   *  (normale Transaktion, ⌘Z holt die externe Fassung wieder). Swift erfährt beides über reviewAction. */
  function reviewAktion(m: Marke, a: ReviewAktion, v: EditorView) {
    if (a === 'zuruecknehmen') {
      if (nurLesen) return;
      let kids: PMNode[] = [];
      if (m.alt.trim()) {
        try { loadMarkdown(m.alt).doc.forEach(c => kids.push(c)); } catch { return; }
        if (m.von > 0) kids = kids.filter(c => c.type !== N.frontmatter);
        kids = kids.filter(c => !(c.type === N.paragraph && c.content.size === 0));
      }
      let von = m.von, bis = m.bis;
      if (m.liste) {
        // Punkte einer Liste: die Punkte der geparsten Liste einsetzen; bliebe die Liste leer, sie ganz entfernen
        const l0 = kids[0];
        if (kids.length === 1 && (l0.type === N.bullet_list || l0.type === N.ordered_list)) { const x: PMNode[] = []; l0.forEach(c => x.push(c)); kids = x; }
        else if (kids.length) return;   // nicht als Punkte lesbar: lieber nichts tun
        const $v = v.state.doc.resolve(von);
        if (!kids.length && von === $v.start() && bis === $v.end()) { von = $v.before(); bis = $v.after(); }
      }
      if (!kids.length && von === 0 && bis >= v.state.doc.content.size) kids = [N.paragraph.create()];
      const altDoc = N.doc.create(null, v.state.doc.slice(von, bis).content);
      const neuDoc = N.doc.create(null, Fragment.fromArray(kids));
      const liste = ersetzungen(altDoc, neuDoc).map(e => ({ ...e, von: e.von + von, bis: e.bis + von, tief: e.tief && { ...e.tief, von: e.tief.von + von, bis: e.tief.bis + von } }));
      let tr = v.state.tr;
      if (!anwenden(tr, liste)) tr = v.state.tr.replaceWith(von, bis, kids);
      v.dispatch(tr.setMeta(reviewSchluessel, { weg: m.ids }));
    } else {
      v.dispatch(v.state.tr.setMeta(reviewSchluessel, { weg: m.ids }).setMeta('addToHistory', false));
    }
    for (const id of m.ids) post({ t: 'reviewAction', hunk: id, action: a });
  }

  // ---------------------------------------------------------------- Suche

  function zeigeTreffer(scroll: boolean) {
    const s = suchSchluessel.getState(view.state)!;
    post({ t: 'treffer', n: s.treffer.length, i: s.cur + 1 });
    if (!scroll || s.cur < 0) return;
    const t = s.treffer[s.cur];
    let r: { top: number; bottom: number };
    if (t.atom >= 0) { const d = view.nodeDOM(t.atom) as HTMLElement | null; if (!d) return; r = d.getBoundingClientRect(); }
    else r = view.coordsAtPos(t.from);
    if (r.top < 70 || r.bottom > innerHeight - 90) scrollBy(0, r.top - innerHeight / 3);
  }

  function find(q: string, keep?: boolean): number {
    const alt = suchSchluessel.getState(view.state);
    let cur = 0;
    if (keep && alt && alt.cur >= 0) cur = alt.cur;
    else if (q) {
      // erster Treffer ab dem oberen Rand
      const t = findeAlle(view.state.doc, q, ATOMAR);
      const i = t.findIndex(x => {
        if (x.atom >= 0) { const d = view.nodeDOM(x.atom) as HTMLElement | null; return !!d && d.getBoundingClientRect().bottom >= 0; }
        try { return view.coordsAtPos(x.from).top >= 0; } catch { return false; }
      });
      cur = i < 0 ? 0 : i;
    }
    view.dispatch(view.state.tr.setMeta(suchSchluessel, { q: q || '', cur }));
    zeigeTreffer(!keep);
    return suchSchluessel.getState(view.state)!.treffer.length;
  }

  function findStep(d: 1 | -1) {
    const s = suchSchluessel.getState(view.state);
    if (!s || !s.treffer.length) return;
    const cur = (s.cur + d + s.treffer.length) % s.treffer.length;
    view.dispatch(view.state.tr.setMeta(suchSchluessel, { q: s.q, cur }));
    zeigeTreffer(true);
  }

  function findClear() {
    view.dispatch(view.state.tr.setMeta(suchSchluessel, { q: '' }));
    post({ t: 'treffer', n: 0, i: 0 });
  }

  // ---------------------------------------------------------------- Darstellung

  function setTheme(t: Theme) {
    theme = t;
    if (t === 'light' || t === 'dark') document.documentElement.dataset.mkTheme = t; else delete document.documentElement.dataset.mkTheme;
    mermaid();
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (theme === 'auto') mermaid(); });

  // ---------------------------------------------------------------- Vertrag C

  const app = {
    view,
    load,
    applyExternal(md: string, o: ApplyExternalOptions): ApplyExternalResult {
      ganz();
      // Mitten in einer Texteingabe (Akzent, IME, Diktat) nicht patchen: nach compositionend bzw. beim nächsten Abholen
      if (view.composing) { warteExtern = [md, o]; return { status: 'deferred', rev }; }
      // Ein zurückgestellter älterer Stand darf danach nicht mehr darüber angewandt werden
      if (warteExtern) { warteExtern = null; post({ t: 'externNachgeholt', status: 'ersetzt', rev }); }
      return externMerken(md, o);
    },
    async flushMarkdown(fo?: FlushOptions): Promise<FlushResult> {
      ganz();
      felderAbschliessen(view);   // offenes HTML-/Quellfeld übernehmen (Etappe 3C)
      domLesen();   // ⌘S direkt nach dem letzten Anschlag: WebKit hat den Buchstaben schon im DOM, ProseMirror noch nicht
      // Zurückgestellte externe Änderung zuerst (sonst ginge sie beim Sichern bzw. im nächsten Abgleich verloren) – aber nie
      // mitten in einer Komposition. Fehlt sie im Ergebnis (noch zurückgestellt oder 'stale'), meldet externOffen das an Swift.
      // Durchsicht R2: nach 'stale' (direkt oder nachgeholt) fehlt die Änderung, bis Swifts Neu-Merge sie anwendet. Nur dessen
      // eigenes Abholen (fuerMerge) bekommt md als Merge-Seite; jedes andere Abholen (⌘S, ⌘W, Plattenabgleich) externOffen.
      const offen = view.composing ? !!warteExtern
        : externNachholen() === 'stale' || (!fo?.fuerMerge && externFehlt());
      if (spiegelUhr) { clearTimeout(spiegelUhr); spiegelUhr = null; }
      const r = serialisieren();
      letzterFlush = { rev, md: r.text };
      if (!offen) {
        abholungen.delete(rev);
        abholungen.set(rev, { doc: view.state.doc, mapping: new Mapping() });
        while (abholungen.size > ABHOL_MAX) abholungen.delete(abholungen.keys().next().value!);
      }
      if (dirty) pruefMarken(r);
      const p = r.problems.find(x => !x.ok);
      return { md: r.text, rev, dirty, ok: r.ok, problem: p ? String(p.reason || '') : undefined, ...(offen ? { externOffen: true } : {}) };
    },
    saved(r: number): boolean {
      ganz();
      if (r !== rev || !letzterFlush || letzterFlush.rev !== r) return false;
      const text = letzterFlush.md;
      if (text !== geladen) {
        const nb = rebaseline(view.state.doc, text);
        if (nb) baseline = nb;
        else {
          // Baum passt nicht zum gesicherten Text (sollte nicht vorkommen): neu laden, Lesestelle bleibt
          load(text, { base });
          return true;
        }
        geladen = text;
      }
      dirty = !isClean(view.state.doc, baseline);
      karteCache = null;
      meldeStatus(true);
      return true;
    },
    exec(cmd: EditorCommand, arg?: unknown): boolean {
      ganz();
      if (nurLesen) return false;
      if (cmd === 'link') return link.steuerung.oeffnen(view);
      if (cmd === 'mathInline' || cmd === 'mathBlock') {
        const ok = formelBefehl(cmd === 'mathBlock')(view.state, view.dispatch, view);
        if (!ok && !view.hasFocus() && !feldHatFokus()) view.focus();
        return ok;
      }
      if (cmd === 'pastePlain') { const ok = rohEinsetzen(String(arg ?? ''))(view.state, view.dispatch, view); if (!view.hasFocus()) view.focus(); return ok; }
      if (cmd === 'table') { const ok = tabelleEinfuegen()(view.state, view.dispatch, view); if (!view.hasFocus()) view.focus(); return ok; }
      const c = befehl(cmd, arg, konv);
      if (!c) return false;
      const ok = c(view.state, view.dispatch, view);
      if (!view.hasFocus() && !feldHatFokus()) view.focus();   // ⌘Z im Formelfeld: Tastatur bleibt dort
      return ok;
    },
    find: (q: string, keep?: boolean) => { ganz(); return find(q, keep); },
    findStep: (d: 1 | -1) => { ganz(); findStep(d); },
    findClear: () => { ganz(); findClear(); },
    setTheme,
    setBase(b: string) { base = b || ''; },
    focus() { if (!nurLesen) view.focus(); },
    topPos: () => { ganz(); return topPos(); },
    scrollToPos: (p: number) => { ganz(); scrollToPos(p); },
    jump: (id: string) => { ganz(); return jump(id); },
    imageSaved(reqId: string, r: { path: string } | { error: string }) { bild.gespeichert(reqId, r); },
    setReview(h: ReviewHunk[]) { ganz(); setzeReview(h || []); },
  };
  return app;
}
