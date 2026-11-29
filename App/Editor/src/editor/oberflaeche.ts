// Kleine Bedienelemente über dem Text: Überschrift-Chip (Neon-Plan 5, Szene 5) und Link-Feld (Szene 4).
// Beide liegen außerhalb des ProseMirror-DOM (document.body), damit nichts davon im Dokument landet.
import { Plugin, PluginKey, TextSelection, type EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type { Mark } from 'prosemirror-model';
import { schema } from '../schema';
import { ueberschrift } from './befehle';

const M = schema.marks, N = schema.nodes;
const el = (tag: string, cls?: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
/** Klick auf ein Bedienelement soll dem Editor den Fokus nicht nehmen. */
const halteFokus = (e: HTMLElement) => e.addEventListener('mousedown', ev => { if (!(ev.target as HTMLElement).closest('input')) ev.preventDefault(); });
/** Knöpfe lösen schon beim Drücken aus (wie Menüs): Fokus bleibt im Editor, kein verlorener Klick. */
const beiDruck = (e: HTMLElement, f: () => void) => e.addEventListener('mousedown', ev => { if (ev.button !== 0) return; ev.preventDefault(); ev.stopPropagation(); f(); });

// ---------------------------------------------------------------- Überschrift-Chip

export function ueberschriftChip() {
  return new Plugin({
    key: new PluginKey('ueberschriftChip'),
    view(view) {
      const chip = el('button', 'pm-chip') as HTMLButtonElement;
      chip.type = 'button';
      chip.tabIndex = -1;
      const menue = el('div', 'pm-menue');
      menue.hidden = true;
      chip.hidden = true;
      document.body.append(chip, menue);
      halteFokus(chip); halteFokus(menue);
      let ebene = 0;
      const zu = () => { menue.hidden = true; };
      beiDruck(chip, () => {
        if (!menue.hidden) return zu();
        menue.replaceChildren();
        for (let l = 0; l <= 6; l++) {
          const b = el('button', 'pm-menue-eintrag' + (l === ebene ? ' an' : ''), l === 0 ? 'Text' : 'Überschrift ' + l);
          (b as HTMLButtonElement).type = 'button';
          b.dataset.l = String(l);
          beiDruck(b, () => { zu(); ueberschrift(l)(view.state, view.dispatch); view.focus(); });
          menue.append(b);
        }
        const r = chip.getBoundingClientRect();
        menue.hidden = false;
        menue.style.left = (Math.max(8, Math.min(r.left, innerWidth - menue.offsetWidth - 8)) + scrollX) + 'px';
        const h = menue.offsetHeight;
        menue.style.top = ((r.bottom + h + 8 > innerHeight ? Math.max(4, r.top - h - 4) : r.bottom + 4) + scrollY) + 'px';
      });
      const setzen = (v: EditorView) => {
        const { $from } = v.state.selection;
        if (!v.hasFocus() && menue.hidden || $from.parent.type !== N.heading || !v.editable) { chip.hidden = true; zu(); return; }
        ebene = $from.parent.attrs.level;
        chip.textContent = 'Überschrift ' + ebene + ' ▾';
        const dom = v.nodeDOM($from.before()) as HTMLElement | null;
        if (!dom || !dom.getBoundingClientRect) { chip.hidden = true; return; }
        const r = dom.getBoundingClientRect();
        chip.hidden = false;
        const w = chip.offsetWidth || 110;
        const links = Math.min(r.right + 14, innerWidth - w - 10);
        chip.style.left = (links + scrollX) + 'px';
        chip.style.top = (r.top + scrollY + Math.max(0, Math.min(r.height, 40) / 2 - 11)) + 'px';
      };
      setzen(view);
      const onScroll = () => { if (!chip.hidden) setzen(view); };
      addEventListener('resize', onScroll);
      return {
        update: v => setzen(v),
        destroy() { chip.remove(); menue.remove(); removeEventListener('resize', onScroll); },
      };
    },
    props: {
      handleDOMEvents: {
        blur: (view) => { setTimeout(() => view.dispatch(view.state.tr.setMeta('fokus', false)), 0); return false; },
        focus: (view) => { setTimeout(() => view.dispatch(view.state.tr.setMeta('fokus', true)), 0); return false; },
      },
    },
  });
}

// ---------------------------------------------------------------- Link-Feld

/** Bereich des Links an der Auswahl (zusammenhängende Spanne mit genau diesem Link-Mark). */
export function linkBereich(state: EditorState): { from: number; to: number; mark: Mark } | null {
  const { $from, $to } = state.selection;
  const m = ($from.nodeAfter && M.link.isInSet($from.nodeAfter.marks)) || ($from.nodeBefore && M.link.isInSet($from.nodeBefore.marks));
  if (!m || !$from.sameParent($to)) return null;
  const spannen: [number, number][] = [];
  let p = $from.start(), s = -1;
  $from.parent.forEach(c => {
    if (m.isInSet(c.marks)) { if (s < 0) s = p; } else if (s >= 0) { spannen.push([s, p]); s = -1; }
    p += c.nodeSize;
  });
  if (s >= 0) spannen.push([s, p]);
  for (const [a, b] of spannen) if ($from.pos >= a && $from.pos <= b && $to.pos <= b) return { from: a, to: b, mark: m };
  return null;
}

export interface LinkSteuerung {
  /** ⌘K: Feld öffnen (vorhandenen Link ändern oder neuen anlegen). */
  oeffnen(view: EditorView): boolean;
}

export function linkFeld(oeffneZiel: (href: string) => void): { plugin: Plugin; steuerung: LinkSteuerung } {
  let api: { bearbeiten(neu: boolean): void } | null = null;
  const plugin = new Plugin({
    key: new PluginKey('linkFeld'),
    view(view) {
      const pop = el('div', 'pm-pop');
      pop.hidden = true;
      document.body.append(pop);
      halteFokus(pop);
      let modus: 'aus' | 'zeigen' | 'bearbeiten' = 'aus';
      let neuAnlegen = false;
      let bereich: { from: number; to: number; mark: Mark | null } | null = null;

      const platzieren = (v: EditorView, pos: number) => {
        const c = v.coordsAtPos(pos);
        pop.style.left = Math.max(8, Math.min(c.left + scrollX, innerWidth + scrollX - pop.offsetWidth - 8)) + 'px';
        pop.style.top = (c.bottom + scrollY + 6) + 'px';
      };
      const schliessen = () => { pop.hidden = true; modus = 'aus'; };
      const knopf = (titel: string, f: () => void, cls = '') => {
        const b = el('button', 'pm-pop-knopf ' + cls, titel) as HTMLButtonElement;
        b.type = 'button'; b.tabIndex = -1;
        beiDruck(b, f);
        return b;
      };
      const zeigen = (v: EditorView, b: { from: number; to: number; mark: Mark }) => {
        modus = 'zeigen'; bereich = b;
        const href = String(b.mark.attrs.href || '');
        const ziel = el('span', 'pm-pop-ziel', href || '(ohne Ziel)');
        ziel.title = href;
        pop.replaceChildren(
          ziel,
          knopf('Öffnen', () => { if (href) oeffneZiel(href); }, 'betont'),
          knopf('Ändern', () => bearbeiten(false)),
          knopf('Entfernen', () => {
            if (!bereich) return;
            v.dispatch(v.state.tr.removeMark(bereich.from, bereich.to, M.link));
            schliessen(); v.focus();
          }),
        );
        pop.title = 'Öffnen auch mit ⌘-Klick';
        pop.hidden = false;
        platzieren(v, b.from);
      };
      const bearbeiten = (neu: boolean) => {
        const v = view;
        neuAnlegen = neu;
        const b = linkBereich(v.state);
        bereich = !neu && b ? b : { from: v.state.selection.from, to: v.state.selection.to, mark: null };
        modus = 'bearbeiten';
        const feld = document.createElement('input');
        feld.className = 'pm-pop-feld';
        feld.type = 'text';
        feld.placeholder = 'Ziel: https://… oder datei.md';
        feld.value = b && !neu ? String(b.mark.attrs.href || '') : '';
        feld.spellcheck = false;
        feld.setAttribute('autocorrect', 'off'); feld.setAttribute('autocapitalize', 'off');
        const fertig = () => {
          const href = feld.value.trim();
          const st = v.state;
          if (!bereich) return schliessen();
          let tr = st.tr;
          if (!href) { if (bereich.mark) tr = tr.removeMark(bereich.from, bereich.to, M.link); }
          else {
            const attrs = { ...(bereich.mark?.attrs ?? {}), href, refId: null, refStyle: null, autolink: false };
            if (bereich.from === bereich.to) {
              tr = tr.insertText(href, bereich.from);
              tr = tr.addMark(bereich.from, bereich.from + href.length, M.link.create(attrs));
              tr = tr.setSelection(TextSelection.create(tr.doc, bereich.from + href.length));
            } else {
              tr = tr.removeMark(bereich.from, bereich.to, M.link).addMark(bereich.from, bereich.to, M.link.create(attrs));
            }
          }
          v.dispatch(tr.scrollIntoView());
          schliessen();
          v.focus();
        };
        feld.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); fertig(); }
          else if (e.key === 'Escape') { e.preventDefault(); schliessen(); v.focus(); }
        });
        pop.replaceChildren(feld, knopf('Fertig', fertig, 'betont'));
        pop.hidden = false;
        platzieren(v, bereich.from);
        feld.focus();
        feld.select();
      };
      api = { bearbeiten };
      const aktualisieren = (v: EditorView) => {
        if (modus === 'bearbeiten') return;
        let b = v.state.selection.empty || v.state.selection instanceof TextSelection ? linkBereich(v.state) : null;
        // Am Linkrand (link inclusive: false) landet Getipptes außerhalb des Links: dort kein Popover, das „im Link“
        // anzeigt (Abschluss-Durchsicht, Szene 4). Entscheidung Word- oder Docs-Verhalten ist noch offen.
        const s = v.state.selection;
        if (b && s.empty && !M.link.isInSet(v.state.storedMarks ?? s.$from.marks())) b = null;
        if (b && v.hasFocus()) zeigen(v, b); else if (modus === 'zeigen') schliessen();
      };
      return {
        update: v => aktualisieren(v),
        destroy() { pop.remove(); api = null; },
      };
    },
  });
  return {
    plugin,
    steuerung: {
      oeffnen(view) {
        if (!api) return false;
        const b = linkBereich(view.state);
        api.bearbeiten(!b);
        return true;
      },
    },
  };
}
