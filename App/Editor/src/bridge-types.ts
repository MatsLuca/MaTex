// Vertrag C: Brücke Swift ↔ JS. Swift ruft window.EditorApp.* per callAsyncJavaScript (contentWorld .page);
// JS meldet über webkit.messageHandlers.matex.postMessage({ t: …, … }) – gleiche Form wie die heutige app.js.

export type Theme = 'auto' | 'light' | 'dark';

/** Überschrift für die Gliederung (wie Ueberschrift in SeitenAnsicht.swift). */
export interface Heading {
  level: number;
  text: string;
  /** Anker-ID nach kern.js-slug (eindeutig, -1/-2 bei Dopplung). */
  id: string;
  /** 1-basierte Zeile im zuletzt geflushten Markdown; 0 = unbekannt. */
  line: number;
}

// ---------------------------------------------------------------- Swift → JS

export interface LoadOptions {
  /** matex-doc://<Ordner>/ – Basis für relative Bilder und Links. */
  base: string;
  /** Neue Datei: History leeren, oben beginnen. */
  reset?: boolean;
  /** Startstelle: Zeile (1-basiert) oder Anker-ID. */
  line?: number;
  anchor?: string;
  theme?: Theme;
}

export interface ApplyExternalOptions {
  /** true: Swift hat lokal Ungespeichertes (der Nutzer tippt) – externe Schritte addToHistory: false, History bleibt. */
  localDirty: boolean;
  /** Zu markierende Änderungen seit gesehenText (Behalten/Zurücknehmen); leer/fehlend = keine Markierung. */
  hunks?: ReviewHunk[];
  /** Ergänzung C9: rev des flushMarkdown, gegen dessen md Swift gemergt hat. Was seither getippt wurde, wird über die
   *  externen Schritte abgebildet (nicht überschrieben). Fehlt es, wird gegen den aktuellen Stand verglichen. */
  basisRev?: number;
  /** Ergänzung C9: als eigener Rückgängig-Schritt (Quelle → Editor, „Extern übernehmen“) statt addToHistory: false. */
  historie?: boolean;
}

/** Ein Änderungsblock gegenüber gesehenText; Offsets im neuen Markdown (UTF-16, LF-normalisiert). */
export interface ReviewHunk {
  id: string;
  from: number;
  to: number;
  /** Text, der bei „Zurücknehmen“ an [from, to) wieder eingesetzt wird. */
  oldRaw: string;
}

export interface ApplyExternalResult {
  /** 'applied': übernommen; 'deferred': IME aktiv, kommt nach compositionend; 'fallback': Neuladen nötig gewesen;
   *  'stale' (Ergänzung C9): seit basisRev Getipptes läge in einer ersetzten Stelle – nichts angewandt, Swift holt neu ab
   *  und mergt (Basis = md von basisRev). */
  status: 'applied' | 'deferred' | 'fallback' | 'stale';
  rev: number;
}

/** Ergänzung C11: fuerMerge = Abholen für Swifts Neu-Merge nach 'stale' – md ohne die offene Änderung ist dort die
 *  lokale Merge-Seite, daher kein externOffen für die 'stale'-Änderung (eine laufende Komposition meldet es weiter). */
export interface FlushOptions {
  fuerMerge?: boolean;
}

export interface FlushResult {
  /** Vollständiges Markdown (ohne BOM, Zeilenenden wie geladen). */
  md: string;
  rev: number;
  dirty: boolean;
  /** Ergänzung C7: false = Schreib-Prüfer hat einen Block abgelehnt; md dann nicht sichern (nur in der Quelle zeigen). */
  ok: boolean;
  /** Grund der Ablehnung (erster Befund). */
  problem?: string;
  /** Ergänzung C10: eine zurückgestellte externe Änderung fehlt in md (Komposition läuft oder sie kam 'stale' zurück) –
   *  md nicht als Dokumentstand übernehmen und nicht als Merge-Basis merken. Ergänzung C11: gilt nach 'stale' (direkt oder
   *  nachgeholt), bis ein applyExternal applied/fallback ergibt oder load kommt (höchstens 30 s), außer bei fuerMerge. */
  externOffen?: boolean;
}

export type EditorCommand =
  | 'undo' | 'redo'
  | 'bold' | 'italic' | 'strike' | 'code' | 'link'
  | 'mathInline' | 'mathBlock'
  | 'heading'        // arg: 0 (Absatz) … 6
  | 'bulletList' | 'orderedList' | 'taskList'
  | 'blockquote' | 'codeBlock' | 'horizontalRule' | 'table'
  | 'pastePlain'     // ⇧⌘V; arg: Text
  | 'selectAll';

export interface EditorApp {
  load(md: string, opts: LoadOptions): void;
  applyExternal(md: string, opts: ApplyExternalOptions): ApplyExternalResult;
  /** Exakter aktueller Stand; Swift wartet darauf vor ⌘S, ⌘W, ⌘Q, ⌘E. */
  flushMarkdown(opts?: FlushOptions): Promise<FlushResult>;
  /** Nach erfolgreichem Sichern von rev: Baseline = gesicherter Text, dirty → false (Ergänzung C1). */
  saved(rev: number): boolean;
  exec(cmd: EditorCommand, arg?: unknown): boolean;
  find(q: string, keep?: boolean): number;
  findStep(d: 1 | -1): void;
  findClear(): void;
  setTheme(t: Theme): void;
  /** Basis-URL nachziehen (erstes Sichern, Sichern unter, Verschieben; Ergänzung C12). */
  setBase(base: string): void;
  /** Fokus in den Editor setzen (z. B. beim Öffnen eines neuen leeren Dokuments; Ergänzung C12). */
  focus(): void;
  /** Lesestelle als Kommazahl (Zeile + Anteil im Block), wie App.topPos in app.js. */
  topPos(): number;
  scrollToPos(p: number): void;
  jump(id: string): boolean;
  /** Antwort auf saveImage (Ergänzung C2): relativer Pfad oder Fehlertext. */
  imageSaved(reqId: string, result: { path: string } | { error: string }): void;
  /** Markierungen für Behalten/Zurücknehmen neu setzen (Ergänzung C3); [] löscht sie. */
  setReview(hunks: ReviewHunk[]): void;
}

// ---------------------------------------------------------------- JS → Swift

export type EditorMessage =
  | { t: 'bereit'; zeit?: { origin: number; bundle: number; jetzt: number } }
  | { t: 'gerendert'; ms: number; blocks: number }
  | { t: 'status'; dirty: boolean; canUndo: boolean; canRedo: boolean; rev: number }
  /** Entprellter Spiegel (500 ms Tipp-Pause, blur) – Absicherung bei WebContent-Absturz. */
  | { t: 'mirror'; md: string; rev: number }
  | { t: 'gliederung'; h: Heading[] }
  | { t: 'aktuell'; id: string | null }
  | { t: 'treffer'; n: number; i: number }
  /** Link öffnen: cmd = ⌘-Klick (sonst nur Popover im Editor, keine Nachricht). */
  | { t: 'link'; href: string; cmd: boolean }
  /** Bild ablegen: Daten base64, Swift antwortet mit EditorApp.imageSaved(reqId, …). */
  | { t: 'saveImage'; reqId: string; name: string; mime: string; data: string }
  /** Schreib-Prüfer hat einen Block abgelehnt; nichts wurde still geschrieben. */
  | { t: 'verifyError'; block: number; reason: string; md: string }
  | { t: 'reviewAction'; hunk: string; action: 'behalten' | 'zuruecknehmen' }
  /** Ergänzung C8: Lesestelle (wie topPos) nach Scroll-Pause; Swift lädt nach einem WebContent-Absturz dorthin. */
  | { t: 'lesestelle'; pos: number }
  /** Ergänzung C10: Komposition (IME, Diktat, Akzent) beginnt/endet – Swift patcht solange nicht. */
  | { t: 'eingabe'; laeuft: boolean }
  /** Ergänzung C10: zurückgestellte applyExternal (status 'deferred') ist erledigt: angewandt, 'stale' (Swift mergt neu),
   *  'fallback' oder 'ersetzt' (durch neueren externen Stand bzw. Laden abgelöst – nichts mehr zu tun). */
  | { t: 'externNachgeholt'; status: 'applied' | 'fallback' | 'stale' | 'ersetzt'; rev: number };

export type EditorMessageType = EditorMessage['t'];

/** Nachricht an Swift senden (außerhalb von WebKit, z. B. in Tests, still verworfen). */
export function post(m: EditorMessage): void {
  try {
    (globalThis as unknown as { webkit: { messageHandlers: { matex: { postMessage(x: unknown): void } } } }).webkit.messageHandlers.matex.postMessage(m);
  } catch { /* kein WebKit */ }
}
