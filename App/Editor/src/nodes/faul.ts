// Etappe 3A: faules Zeichnen teurer Atome (KaTeX, Mermaid) – nur im Sichtbereich + 800 px Puffer (IntersectionObserver),
// in Häppchen mit höchstens 8 ms je Bild. Höhenänderungen oberhalb des Sichtbereichs werden ausgeglichen (kein Scroll-Sprung).

export interface FaulZiel {
  el: HTMLElement;
  /** Echten Inhalt einsetzen (einmal). */
  zeichne(): void;
  /** Nach dem Zeichnen (Layout steht): z. B. Höhe für den Zwischenspeicher messen. */
  gemessen?(): void;
}

const PUFFER = 800;
/** Scroll-Verankerung des Browsers (WebKit mit overflow-anchor): gleicht Höhenänderungen oberhalb des Fensters selbst aus.
 *  Gemessen genauer als der eigene Ausgleich (Formelsammlung, 25 Schritte aufwärts: ≤ 1,1 px gegen ≤ 3,8 px).
 *  Verworfen: content-visibility für Blöcke außerhalb des Fensters – erstes Layout nicht schneller (124 ms), aber die
 *  geschätzten Höhen ließen beim Zurückscrollen bis 2300 px springen. */
export const VERANKERT = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('overflow-anchor', 'auto');
const BUDGET_MS = 8;

const jetzt = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class Faul {
  private io: IntersectionObserver | null = null;
  /** Angemeldet, noch nicht gezeichnet. */
  private offen = new Set<FaulZiel>();
  /** Im Puffer-Bereich, noch nicht gezeichnet. */
  private nah = new Set<FaulZiel>();
  private zuEl = new WeakMap<Element, FaulZiel>();
  private uhr: number | null = null;
  /** Wurzel des Dokuments (view.dom) – ihre Kinder dienen als Anker für den Scroll-Ausgleich. */
  wurzel: HTMLElement | null = null;
  /** Höhenänderungen oberhalb des Fensters selbst ausgleichen (sonst: Scroll-Verankerung des Browsers). */
  /** Eigener Anker-Ausgleich beim Zeichnen (nur ohne Scroll-Verankerung des Browsers). */
  ausgleichen = !VERANKERT;
  /** Gemessen (für Prüfläufe): gezeichnete Ziele, Zeit, Ausgleich. */
  zahlen = { gezeichnet: 0, ms: 0, ausgleich: 0, laeufe: 0, erstesAnmelden: 0, sofortVon: 0, sofortBis: 0, zustand: 0 };

  constructor() {
    // Für Prüfläufe (MATEX-Prüfhilfe js): Zahlen und offene Ziele ansehen
    (globalThis as Record<string, unknown>).MaTexFaul = this;
    if (typeof IntersectionObserver !== 'undefined') {
      // Puffer: mindestens 800 px, sonst 2,5 Fensterhöhen. Springt der Blick weiter als der Puffer, wird ein Platzhalter
      // im Fenster gezeichnet; ist er der Scroll-Anker, unterdrückt WebKit die Verankerung (gemessen: 155 px Versatz bei
      // 900-px-Sprüngen und 1,5 Fensterhöhen Puffer).
      const p = Math.max(PUFFER, Math.round((typeof innerHeight === 'number' ? innerHeight : 0) * 2.5));
      this.io = new IntersectionObserver(e => this.sicht(e), { rootMargin: p + 'px 0px ' + p + 'px 0px' });
    }
  }

  /** Ohne IntersectionObserver (jsdom) sofort zeichnen. */
  get faul(): boolean { return !!this.io; }

  anmelden(z: FaulZiel) {
    if (!this.io) { z.zeichne(); return; }
    if (!this.offen.size) this.zahlen.erstesAnmelden = jetzt();
    this.offen.add(z);
    this.zuEl.set(z.el, z);
    this.io.observe(z.el);
  }

  abmelden(z: FaulZiel) {
    this.offen.delete(z);
    this.nah.delete(z);
    this.io?.unobserve(z.el);
  }

  /** Gezeichnet ist gezeichnet: nicht mehr beobachten. */
  private fertig(z: FaulZiel) {
    this.offen.delete(z);
    this.nah.delete(z);
    this.io?.unobserve(z.el);
  }

  private sicht(eintraege: IntersectionObserverEntry[]) {
    for (const e of eintraege) {
      const z = this.zuEl.get(e.target);
      if (!z || !this.offen.has(z)) continue;
      if (e.isIntersecting) this.nah.add(z); else this.nah.delete(z);
    }
    // Gleich zeichnen (IntersectionObserver meldet nach dem Layout): spart ein Bild gegenüber requestAnimationFrame
    if (this.uhr !== null) { cancelAnimationFrame(this.uhr); this.uhr = null; }
    if (this.nah.size) this.lauf(BUDGET_MS);
  }

  private plane() {
    if (this.uhr !== null || !this.nah.size) return;
    this.uhr = requestAnimationFrame(() => { this.uhr = null; this.lauf(BUDGET_MS); });
  }

  /** Anker für den Ausgleich: Textstelle am oberen Fensterrand (genau, auch mitten in einem langen Absatz),
   *  sonst der oberste sichtbare Block. */
  private anker(): { lage(): number | null; top: number } | null {
    const w = this.wurzel;
    if (!w) return null;
    const d = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null };
    if (d.caretRangeFromPoint) {
      const wr = w.getBoundingClientRect();
      const r = d.caretRangeFromPoint(wr.left + 4, 4);
      const n = r?.startContainer;
      if (r && n && n.nodeType === 3 && w.contains(n)) {
        const off = r.startOffset;
        const lage = () => {
          if (!n.isConnected) return null;
          const q = document.createRange();
          q.setStart(n, Math.min(off, (n as Text).length));
          q.collapse(true);
          const rr = q.getClientRects()[0] ?? q.getBoundingClientRect();
          return rr ? rr.top : null;
        };
        const t = lage();
        // Textstelle innerhalb eines Platzhalters verschwindet beim Zeichnen – dann gilt der Block
        const b = this.block();
        if (t !== null && t > -200 && t < 200) {
          const bt = b ? b.top : 0;
          return { lage: () => { const x = lage(); if (x !== null) return x - t + bt; return b && b.el.isConnected ? b.el.getBoundingClientRect().top : null; }, top: bt };
        }
      }
    }
    const b = this.block();
    if (!b) return null;
    return { lage: () => (b.el.isConnected ? b.el.getBoundingClientRect().top : null), top: b.top };
  }

  /** Top-Level-Block (Kind der Wurzel), in dem el steht. */
  private oben(el: Element): Element | null {
    let e: Element | null = el;
    while (e && e.parentElement !== this.wurzel) e = e.parentElement;
    return e;
  }

  /** Top-Level-Blöcke, die das Fenster schneiden (Binärsuche, dann vorwärts). */
  private sichtbareBloecke(hoch: number): Set<Element> {
    const out = new Set<Element>();
    const k = this.wurzel?.children;
    if (!k || !k.length) return out;
    let lo = 0, hi = k.length - 1, hit = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (k[m].getBoundingClientRect().bottom > 0) { hit = m; hi = m - 1; } else lo = m + 1;
    }
    for (let i = Math.max(0, hit); i < k.length; i++) {
      if (k[i].getBoundingClientRect().top > hoch) break;
      out.add(k[i]);
    }
    return out;
  }

  private block(): { el: Element; top: number } | null {
    const k = this.wurzel?.children;
    if (!k || !k.length) return null;
    let lo = 0, hi = k.length - 1, hit = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      const r = k[m].getBoundingClientRect();
      if (r.bottom > 0) { hit = m; hi = m - 1; } else lo = m + 1;
    }
    if (hit < 0) return null;
    return { el: k[hit], top: k[hit].getBoundingClientRect().top };
  }

  /** Häppchen zeichnen: zuerst, was im Fenster steht, dann der Puffer; danach Lage des Ankers wiederherstellen. */
  private lauf(budget: number, nurSichtbar = false) {
    const t0 = jetzt();
    const hoch = typeof innerHeight === 'number' ? innerHeight : 800;
    const liste: { z: FaulZiel; top: number }[] = [];
    // Beim Laden: nur Ziele in den sichtbaren Top-Level-Blöcken messen (3300 Lageabfragen bei der Formelsammlung gespart).
    const sichtbar = nurSichtbar ? this.sichtbareBloecke(hoch) : null;
    for (const z of (nurSichtbar ? this.offen : this.nah)) {
      if (sichtbar && !sichtbar.has(this.oben(z.el) as Element)) continue;
      const r = z.el.getBoundingClientRect();
      if (nurSichtbar && (r.bottom < 0 || r.top > hoch)) continue;
      liste.push({ z, top: r.top });
    }
    // Im Fenster zuerst (von oben), dann nach Abstand zum Fenster
    const abstand = (t: number) => (t >= 0 && t <= hoch ? t - 1e6 : Math.abs(t < 0 ? t : t - hoch));
    liste.sort((a, b) => abstand(a.top) - abstand(b.top));
    const a = this.anker();
    const fertige: FaulZiel[] = [];
    for (const { z, top } of liste) {
      // Was schon im Fenster steht, immer zeichnen (sonst sähe man Platzhalter); der Puffer nur im Zeitbudget
      const imFenster = top >= -50 && top <= hoch;
      if (!imFenster && jetzt() - t0 > budget && fertige.length) break;
      z.zeichne();
      this.fertig(z);
      fertige.push(z);
    }
    const nach = this.ausgleichen ? a?.lage() : null;   // erzwingt das Layout
    if (a && nach != null) {
      const d = nach - a.top;
      if (Math.abs(d) >= 0.5) { scrollBy(0, d); this.zahlen.ausgleich += d; }
    }
    for (const z of fertige) z.gemessen?.();
    this.zahlen.gezeichnet += fertige.length;
    this.zahlen.ms += jetzt() - t0;
    this.zahlen.laeufe++;
    if (this.nah.size) this.plane();
  }

  /** Beim Laden: alles im Fenster sofort zeichnen (erste Seite fertig, bevor `gerendert` gemeldet wird). */
  sofort() {
    this.zahlen.sofortVon = jetzt();
    if (this.io && this.offen.size) this.lauf(Infinity, true);
    this.zahlen.sofortBis = jetzt();
  }

  /** Ziel sofort zeichnen (z. B. nach einer Bearbeitung, die sichtbar ist). */
  jetzt(z: FaulZiel) {
    if (!this.offen.has(z)) return;
    z.zeichne();
    this.fertig(z);
  }

  offene(): number { return this.offen.size; }

}
