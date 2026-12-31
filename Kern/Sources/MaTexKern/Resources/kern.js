// MaTexKern: gemeinsamer Markdown-Kern für Matex und andere Apps (28.11.2026).
// Abgeleitet aus einem älteren Markdown-Renderer (Sanitizing, Zeilen-Mapping, Front Matter, Lazy-Mermaid), ohne App-Brücken.
// render() ist DOM-frei (läuft auch in JavaScriptCore); mount() und renderMermaid() brauchen einen Browser/WebView.
// Mathe rendert KaTeX innerhalb der marked-Tokenizer, Markdown sieht die Formel nie.
// Sicherheit: rohes HTML nur als kleine Tag-Liste ohne Attribute (plus <img> mit src/alt/Maßen), Links nur mit bekanntem Schema.
(function (root) {
  'use strict';
  if (root.MaTexKern) return;

  // ---------------------------------------------------------------- Hilfen

  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const escText = s => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const unesc = s => String(s).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const newlines = s => { let n = 0; for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++; return n; };
  const slug = t => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

  // Zustand des laufenden render()-Aufrufs (render ist synchron, ein Aufruf zur Zeit).
  let ctx = null;

  // ---------------------------------------------------------------- Mathe

  // KaTeX kennt \dddot und \ddddot nicht: Punkte in Größe und Höhe von \ddot darüber setzen, in Hochzahlen und
  // kleinen Brüchen kleiner.
  const punkte = n => {
    const satz = (stil, abstand, tiefer) =>
      '{\\overset{\\raisebox{' + tiefer + '}{$' + stil + ' ' + Array(n).fill('.').join('\\mkern' + abstand + 'mu ') + '$}}{#1}}';
    const gross = satz('\\textstyle', -2, '-0.1em'), klein = satz('\\scriptstyle', -1.5, '-0.15em');
    return '{\\mathchoice{' + gross + '}{' + gross + '}{' + klein + '}{' + klein + '}}';
  };
  const DDDOT = punkte(3), DDDDOT = punkte(4);

  function renderKatex(text, display) {
    if (typeof katex === 'undefined') return '<code>' + esc(text) + '</code>';
    try {
      return katex.renderToString(text, {
        displayMode: !!display, throwOnError: false, errorColor: '#e5534b', strict: 'ignore',
        // \href nur für Sprungmarken im Dokument (\eqref), nie nach draußen.
        trust: c => c.command === '\\href' && /^#/.test(c.url || ''),
        macros: { '\\eqref': '\\href{###1}{(\\text{#1})}', '\\dddot': DDDOT, '\\ddddot': DDDDOT }
      });
    } catch (e) {
      return '<span class="math-error" title="' + esc(e.message) + '">' + esc(text) + '</span>';
    }
  }

  // Blockformeln nur am Zeilenanfang: sonst zerlegt start() einen Absatz mit "$$a$$" mitten im Satz.
  // Nur melden, wo die Formel auch vollständig ist: ein Schnitt ohne Treffer ließe marked den Absatz falsch
  // zusammenflicken (Zeilenumbruch fehlt in raw/text, "a\n\\[" → "a\\[").
  // Vollständig heißt: hinter dem Kopf mindestens ein Zeichen, danach irgendwo ein gültiger Schluss (Schluss-Token,
  // dann nur Leerzeichen/Tabs bis Zeilen- oder Textende). Genau dann trifft re (faul, [\s\S]+?).
  // Geprüft per indexOf bzw. einfacher Such-Regex ab dem Kopf statt mit re über den ganzen Rest (kein Zurücksetzen von
  // [\s\S]+? je Zeichen) und ganz ohne Gedächtnis über Aufrufe: marked ruft start() je Absatz neu auf, verschachtelte
  // Lexer (Zitat, Liste, Tabelle) mit eigenen Texten – ein Gedächtnis je Text würden sie ständig verwerfen.
  const reEsc = s => s.replace(/[\\{}$*[\]]/g, '\\$&');
  const NAH = 32; // so viele Treffer per indexOf (nativ, auch ohne JIT schnell), danach eine Such-Regex
  const schlussMuster = new Map();
  const hatSchluss = (src, c, ab) => {
    let j = src.indexOf(c, ab);
    for (let n = 0; j >= 0 && n < NAH; n++, j = src.indexOf(c, j + 1)) {
      let k = j + c.length;
      while (k < src.length && (src.charCodeAt(k) === 32 || src.charCodeAt(k) === 9)) k++;
      if (k === src.length || src.charCodeAt(k) === 10) return true;
    }
    if (j < 0) return false;
    let re = schlussMuster.get(c);
    if (!re) {
      if (schlussMuster.size > 64) schlussMuster.clear();
      re = new RegExp(reEsc(c) + '[ \\t]*(?:\\n|$)', 'g');
      schlussMuster.set(c, re);
    }
    re.lastIndex = j;
    return re.test(src);
  };
  const lineStart = (src, token, close, key) => {
    let i = src.indexOf(token);
    while (i > 0 && src[i - 1] !== '\n') i = src.indexOf(token, i + 1);
    if (i < 0) return undefined;
    // $$ / \[: nur der erste Kandidat zählt – hat er keinen Schluss, haben spätere auch keinen.
    if (!key) return hatSchluss(src, close, i + token.length + 1) ? i : undefined;
    // \begin: je Umgebungsname. Nach NAH Kandidaten schließt eine Such-Regex die gescheiterten Namen aus (sonst
    // liefe jeder Aufruf über jeden späteren Kandidaten desselben Namens).
    const fehl = new Set();
    let weiter = null, n = 0;
    while (i >= 0) {
      const name = (i === 0 || src[i - 1] === '\n') ? key(src, i) : null;
      if (name !== null && !fehl.has(name)) {
        if (hatSchluss(src, '\\end{' + name + '}', i + 7 + name.length + 2)) return i;
        fehl.add(name);
        weiter = null;
      }
      if (++n < NAH) { i = src.indexOf(token, i + 1); continue; }
      if (!weiter) weiter = new RegExp('\\n\\\\begin\\{(?!(?:' + [...fehl].map(reEsc).join('|') + ')\\})[a-zA-Z*]{1,40}\\}', 'g');
      weiter.lastIndex = i + 1;
      const m = weiter.exec(src);
      i = m ? m.index + 1 : -1;
    }
    return undefined;
  };
  // Umgebungsname hinter \begin{ an Position i (ohne slice/RegExp: läuft je Kandidat), sonst null.
  const envName = (src, i) => {
    let j = i + 7;
    for (; j < src.length && j < i + 48; j++) {
      const ch = src.charCodeAt(j);
      if (!((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 42)) break;
    }
    return j > i + 7 && src[j] === '}' ? src.slice(i + 7, j) : null;
  };
  const block = (name, start, close, re, take, key) => {
    return {
    name, level: 'block',
    start(src) { return lineStart(src, start, close, key); },
    tokenizer(src) { const m = re.exec(src); if (m) return { type: name, raw: m[0], text: take(m) }; },
    renderer(t) { return '<div class="math-block">' + renderKatex(t.text, true) + '</div>\n'; }
    };
  };

  const mathExtensions = [
    block('mathBlockDollar', '$$', '$$', /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/, m => m[1].trim()),
    block('mathBlockBracket', '\\[', '\\]', /^\\\[([\s\S]+?)\\\][ \t]*(?:\n|$)/, m => m[1].trim()),
    block('mathEnvironment', '\\begin{', null, /^\\begin\{([a-zA-Z*]+)\}([\s\S]+?)\\end\{\1\}[ \t]*(?:\n|$)/, m => m[0].trim(), envName),
    { name: 'mathInlineDollarPair', level: 'inline',
      start(src) { const i = src.indexOf('$$'); return i < 0 ? undefined : i; },
      tokenizer(src) { const m = /^\$\$([^\n]+?)\$\$/.exec(src); if (m) return { type: 'mathInlineDollarPair', raw: m[0], text: m[1].trim() }; },
      renderer(t) { return renderKatex(t.text, true); } },
    { name: 'mathInlineParen', level: 'inline',
      start(src) { const i = src.indexOf('\\('); return i < 0 ? undefined : i; },
      tokenizer(src) { const m = /^\\\(([\s\S]+?)\\\)/.exec(src); if (m) return { type: 'mathInlineParen', raw: m[0], text: m[1].trim() }; },
      renderer(t) { return renderKatex(t.text, false); } },
    { name: 'mathInlineDollar', level: 'inline',
      start(src) {
        let i = 0;
        while (i < src.length) {
          const idx = src.indexOf('$', i);
          if (idx < 0) return undefined;
          if (idx > 0 && src[idx - 1] === '\\') { i = idx + 1; continue; }
          if (src[idx + 1] === '$') { i = idx + 2; continue; }
          return idx;
        }
      },
      // Pandoc-Regel: kein Leerzeichen innen an den Rändern, keine Ziffer direkt danach ($5 und $10 bleiben Text).
      tokenizer(src) { const m = /^\$(?!\s)((?:\\.|[^\$\n\\])+?)(?<![\s\\])\$(?!\d)/.exec(src); if (m) return { type: 'mathInlineDollar', raw: m[0], text: m[1] }; },
      renderer(t) { return renderKatex(t.text, false); } }
  ];

  // ---------------------------------------------------------------- Links und Bilder

  /// Relatives Ziel gegen baseURL auflösen (ohne URL-Klasse: läuft auch ohne Browser).
  function resolve(rel) {
    const base = ctx && ctx.base;
    if (!base || /^[a-z][a-z0-9+.-]*:/i.test(rel) || rel.startsWith('/') || rel.startsWith('#')) return rel;
    return (base.endsWith('/') ? base : base + '/') + rel;
  }

  /// Link-Ziel prüfen: nur bekannte Schemata, sonst null (Link fällt weg, Text bleibt).
  function safeHref(href) {
    href = String(href || '').trim();
    if (!href) return '';
    const probe = href.replace(/[\x00-\x20\x7f]/g, '');
    const m = /^([a-z][a-z0-9+.-]*):/i.exec(probe);
    if (m) return /^(https?|mailto|tel|file)$/i.test(m[1]) ? href : null;
    return resolve(href);
  }

  function imageHTML(src, alt, width, height) {
    // Steuerzeichen raus (der Browser streicht sie beim Parsen ohnehin: "ht<TAB>tp:" wäre sonst ein Netzbild).
    src = String(src).replace(/[\x00-\x1f\x7f]/g, '').trim();
    const probe = src.replace(/\s/g, '');
    // Netzquelle: http(s): und protokollrelativ (//host; ein Rückstrich zählt im Browser wie /).
    if (/^(https?:|[\/\\]{2})/i.test(probe) && !(ctx && ctx.remoteImages)) {
      // Kein Netz ohne Erlaubnis — als Verweis zeigen statt still leer.
      return '<a class="net-img" href="' + esc(src) + '">' + esc(alt || src) + '</a>';
    }
    if (!/^data:image\//i.test(probe) && /^[a-z][a-z0-9+.-]*:/i.test(probe) && !/^(https?|file):/i.test(probe)) return esc(alt);
    src = resolve(src);
    let size = '';
    if (width && /^\d+(%|px)?$/.test(width)) size += ' width="' + esc(width) + '"';
    if (height && /^\d+(px)?$/.test(height)) size += ' height="' + esc(height) + '"';
    return '<img src="' + esc(src) + '" alt="' + esc(alt) + '"' + size + '>';
  }

  // Rohes HTML: nur harmlose Tags, neu gebaut ohne Attribute. Ausnahmen: <img> (src/alt/width/height), <a> (geprüftes href),
  // align="left|center|right" an Absätzen, Kästen und Überschriften. Kommentare fallen weg.
  const SAFE_TAG = /^<(\/?)(br|sub|sup|kbd|b|i|u|s|em|strong|mark|small|del|ins|details|summary|hr|p|div|span|center|abbr|cite|q|var|samp|code|pre|blockquote|dl|dt|dd|ul|ol|li|h[1-6]|a)(?=[\s\/>])[^<>]*>$/i;
  function attribute(tag) {
    const attrs = {};
    tag.replace(/([a-zA-Z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g, (_, k, a, b, c) => { attrs[k.toLowerCase()] = unesc(a !== undefined ? a : b !== undefined ? b : c); return ''; });
    return attrs;
  }
  function safeTag(tag, zu, name) {
    if (zu) return '</' + name + '>';
    const attrs = attribute(tag);
    if (/^a$/i.test(name)) {
      const href = safeHref(attrs.href);
      return href ? '<a href="' + esc(href) + '">' : '<a>';
    }
    const al = /^(p|div|h[1-6])$/i.test(name) && /^(left|center|right)$/i.exec(attrs.align || '');
    return '<' + name + (al ? ' align="' + al[1].toLowerCase() + '"' : '') + '>';
  }
  function safeImg(tag) {
    const attrs = attribute(tag);
    if (attrs.src === undefined) return escText(tag);
    return imageHTML(attrs.src, attrs.alt || '', attrs.width, attrs.height);
  }
  function safeHTML(html) {
    return String(html).replace(/<!--[\s\S]*?-->/g, '').split(/(<[^<>]*>)/g).map(part => {
      if (!part.startsWith('<')) return escText(part);
      const m = SAFE_TAG.exec(part);
      if (m) return safeTag(part, m[1], m[2]);
      if (/^<img\s/i.test(part)) return safeImg(part);
      return escText(part);
    }).join('');
  }

  /// Block-Tags je Block ausgleichen: schließende ohne Gegenstück fallen weg, offene werden am Ende geschlossen —
  /// sonst bricht ein rohes </div> aus dem .blk-Wrapper des Blocks aus.
  const TRACKED = /^(div|p|span|center|blockquote|pre|ul|ol|li|details|summary|dl|dt|dd|h[1-6]|a)$/;
  function balance(html) {
    const stack = [];
    const out = html.replace(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi, (tag, close, name) => {
      name = name.toLowerCase();
      if (!TRACKED.test(name) || /\/>$/.test(tag)) return tag;
      if (!close) { stack.push(name); return tag; }
      const i = stack.lastIndexOf(name);
      if (i < 0) return '';
      const inner = stack.splice(i).reverse().map(n => '</' + n + '>');
      return inner.join('');
    });
    return out + stack.reverse().map(n => '</' + n + '>').join('');
  }

  // ---------------------------------------------------------------- Zeilen

  /// Zeile (0-basiert, ab from) in lines, deren Inhalt mit der ersten nichtleeren Zeile von raw übereinstimmt.
  function findLine(lines, raw, from) {
    const first = String(raw).split('\n').map(s => s.trim()).find(s => s.length);
    if (!first) return from;
    for (let i = from; i < lines.length; i++) if (lines[i].trim() === first) return i;
    for (let i = from; i < lines.length; i++) if (lines[i].includes(first)) return i;
    return from;
  }
  const span = raw => Math.max(0, newlines(String(raw).replace(/\n+$/, '')));

  /// Zeile → Element-ID eintragen (die erste Zeile gewinnt); liefert das id-Attribut oder ''.
  function claim(line) {
    if (ctx.lineIds.has(line)) return '';
    const id = 'mk-l' + line;
    ctx.lineIds.set(line, id);
    return ' id="' + id + '"';
  }

  /// Klartext eines Token-Baums (für Überschriften-Text und -ID).
  function plain(tokens) {
    let out = '';
    for (const t of tokens || []) {
      if (t.tokens && t.tokens.length) out += plain(t.tokens);
      else if (t.type === 'br') out += ' ';
      else if (t.type === 'html') continue;
      else if (typeof t.text === 'string') out += unesc(t.text);
    }
    return out;
  }

  // ---------------------------------------------------------------- Parser

  const baseRenderer = new marked.Renderer();
  const renderer = {
    html(token) { return safeHTML(token.text || token.raw || ''); },
    image(token) { return imageHTML(token.href || '', token.text || '', null, null); },
    link(token) {
      const inner = this.parser.parseInline(token.tokens);
      const href = safeHref(token.href);
      if (href === null) return inner;
      return '<a href="' + esc(href) + '"' + (token.title ? ' title="' + esc(token.title) + '"' : '') + '>' + inner + '</a>';
    },
    code(token) {
      const lang = (token.lang || '').trim().split(/\s+/)[0].toLowerCase();
      if (lang === 'mermaid') return '<div class="mermaid" data-code="' + encodeURIComponent(token.text) + '"></div>';
      if (lang === 'math' || lang === 'latex' || lang === 'tex' || lang === 'katex') return '<div class="math-block">' + renderKatex(token.text, true) + '</div>';
      return '<pre><code' + (lang ? ' class="language-' + esc(lang) + '"' : '') + '>' + esc(token.text) + '</code></pre>';
    },
    heading(token) {
      const text = plain(token.tokens).trim();
      let id = slug(text) || 'abschnitt';
      if (ctx.used[id] !== undefined) id += '-' + (++ctx.used[id]); else ctx.used[id] = 0;
      ctx.headings.push({ level: token.depth, text, id, line: ctx.blockLine });
      return '<h' + token.depth + ' id="' + esc(id) + '">' + this.parser.parseInline(token.tokens) + '</h' + token.depth + '>\n';
    },
    // Listenpunkte bekommen eigene Zeilen (verschachtelte erst nach dem Elternpunkt, daher Cursor).
    listitem(item) {
      const at = findLine(ctx.lines, item.raw, ctx.cursor);
      ctx.cursor = at + 1;
      const end = at + span(item.raw);
      const html = baseRenderer.listitem.call(this, item);
      return html.replace(/^<li>/, () => '<li' + claim(at + 1) + ' data-l="' + (at + 1) + '" data-e="' + (end + 1) + '">');
    },
    // Tabellenzeilen: Kopf = Zeile des Blocks, Trennzeile übersprungen, dann je Zeile eine.
    table(token) {
      const html = baseRenderer.table.call(this, token);
      let n = 0;
      return html.replace(/<tr>/g, () => {
        const line = ctx.blockLine + (n === 0 ? 0 : n + 1);
        n++;
        return '<tr' + claim(line) + ' data-l="' + line + '" data-e="' + line + '">';
      });
    }
  };

  const parsers = {};
  function parserFor(opts) {
    const key = (opts.breaks ? 'b' : '-') + (opts.math === false ? '-' : 'm');
    if (!parsers[key]) {
      // Standard wie GitHub: weiche Umbrüche fließen, "  " am Zeilenende = <br>; breaks: true macht jeden Umbruch hart.
      const p = new marked.Marked({ gfm: true, breaks: !!opts.breaks });
      p.use({ extensions: opts.math === false ? [] : mathExtensions, renderer });
      parsers[key] = p;
    }
    return parsers[key];
  }

  // Front Matter (--- … --- ganz am Anfang); gleiche Regel für render und tokenize.
  const FRONT = /^---[ \t]*\n([\s\S]*?\n)?---[ \t]*(\n|$)/;

  // ---------------------------------------------------------------- tokenize (Vertrag A, für den Editor)

  /// tokenize(markdown, { breaks, math }) → { src, frontmatter, body, tokens, links }
  /// src = Eingabe mit \r\n/\r → \n (sonst unverändert, BOM bleibt Sache des Aufrufers); frontmatter = roher Kopf inkl.
  /// Schlussumbruch oder null; body = src ohne Kopf; tokens = marked-Lexer-Ausgabe (gleiche Grammatik wie render, mit
  /// Mathe-Tokens), jedes Top-Level-Token mit raw; links = Referenz-Definitionen ([id]: url). Wirft, wenn marked wirft.
  function tokenize(text, opts) {
    opts = opts || {};
    const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    const front = FRONT.exec(src);
    const frontmatter = front ? front[0] : null;
    const body = front ? src.slice(front[0].length) : src;
    const tokens = parserFor(opts).lexer(body);
    const links = Object.assign({}, tokens.links || {});
    return { src, frontmatter, body, tokens: Array.from(tokens), links };
  }

  // ---------------------------------------------------------------- render (DOM-frei)

  /// render(markdown, { baseURL, breaks, math, remoteImages }) → { html, headings:[{level,text,id,line}], lines:[{line,id}] }
  function render(text, opts) {
    opts = opts || {};
    text = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    const parser = parserFor(opts);
    ctx = { lines: text.split('\n'), base: opts.baseURL || '', remoteImages: !!opts.remoteImages,
            used: {}, headings: [], lineIds: new Map(), blockLine: 1, cursor: 0 };
    try {
      const out = [];
      let body = text, offsetLines = 0;
      // Front Matter (--- … --- am Anfang) als eigener, leiser Block statt Trennlinie + Überschrift.
      const front = FRONT.exec(text);
      if (front) {
        const n = newlines(front[0].replace(/\n$/, '')) + 1;
        out.push('<div class="blk front"' + claim(1) + ' data-l="1" data-e="' + n + '"><details><summary>Eigenschaften</summary><pre>' + esc(front[0].replace(/\n$/, '')) + '</pre></details></div>');
        body = text.slice(front[0].length);
        offsetLines = newlines(front[0]) + (front[2] ? 0 : 1);
      }
      let tokens;
      try { tokens = parser.lexer(body); } catch (e) {
        return { html: '<div class="render-error">Markdown ließ sich nicht lesen: ' + esc(e.message) + '</div>', headings: [], lines: [] };
      }
      let cursor = 0, line = offsetLines;
      for (const tok of tokens) {
        const found = body.indexOf(tok.raw, cursor);
        const start = found >= 0 ? found : cursor;
        line += newlines(body.slice(cursor, start));
        const lead = /^\n*/.exec(tok.raw)[0].length;
        const first = line + lead + 1;
        const last = line + lead + span(tok.raw.slice(lead)) + 1;
        cursor = start + tok.raw.length;
        line += newlines(tok.raw);
        if (tok.type === 'space' || tok.type === 'def') continue;
        ctx.blockLine = first;
        ctx.cursor = first - 1;
        const one = [tok];
        one.links = tokens.links;
        const idAttr = claim(first);
        let html;
        try { html = balance(parser.parser(one)); } catch (e) { html = '<pre>' + esc(tok.raw) + '</pre>'; }
        const fenced = tok.type === 'code' && /^\s{0,3}(\x60{3,}|~{3,})/.test(tok.raw) ? ' data-f="1"' : '';
        out.push('<div class="blk"' + idAttr + ' data-l="' + first + '" data-e="' + last + '" data-t="' + esc(tok.type) + '"' + fenced + '>' + html + '</div>');
      }
      const lines = [...ctx.lineIds].map(([l, id]) => ({ line: l, id })).sort((a, b) => a.line - b.line);
      return { html: out.join('\n'), headings: ctx.headings, lines };
    } finally { ctx = null; }
  }

  // ---------------------------------------------------------------- Mermaid (erst laden, wenn gebraucht)

  let mermaidLoading = null, mermaidLib = '';
  function defaultLoader() {
    if (typeof mermaid !== 'undefined') return Promise.resolve();
    if (!mermaidLoading) {
      mermaidLoading = new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = (mermaidLib && !mermaidLib.endsWith('/') ? mermaidLib + '/' : mermaidLib) + 'mermaid.min.js';
        s.onload = ok;
        s.onerror = () => { mermaidLoading = null; fail(new Error('mermaid.min.js fehlt')); };
        document.head.appendChild(s);
      });
    }
    return mermaidLoading;
  }

  let mermaidBusy = false, mermaidAgain = null, mermaidInit = null;
  function systemTheme() {
    return root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default';
  }

  /// renderMermaid(root, { theme: 'dark'|'default', loader: () => Promise, libURL }) — rendert alle Diagramme unter root;
  /// ein Themenwechsel zeichnet fertige Diagramme neu. Lädt mermaid.min.js nur, wenn ein Diagramm da ist.
  async function renderMermaid(rootEl, o) {
    o = o || {};
    if (o.libURL) mermaidLib = o.libURL;
    const theme = o.theme || systemTheme();
    const todo = () => [...rootEl.querySelectorAll('.mermaid')].filter(d => d.dataset.done !== theme);
    if (!todo().length) return;
    if (mermaidBusy) { mermaidAgain = [rootEl, o]; return; }
    mermaidBusy = true;
    try {
      await (o.loader || defaultLoader)();
      if (mermaidInit !== theme) {
        const font = getComputedStyle(rootEl).getPropertyValue('--mk-font-body').trim() || '-apple-system, system-ui, sans-serif';
        // strict: kein HTML und keine Klick-Handler aus Diagrammtexten.
        mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict', fontFamily: font });
        mermaidInit = theme;
      }
      for (const d of todo()) {
        try {
          const { svg } = await mermaid.render('mk-m-' + Math.random().toString(36).slice(2, 10), decodeURIComponent(d.dataset.code || ''));
          d.innerHTML = svg;
        } catch (err) {
          d.innerHTML = '<div class="render-error">Mermaid: ' + esc(err && err.message || err) + '</div>';
          document.querySelectorAll('body > [id^="dmk-m-"], body > [id^="mk-m-"]').forEach(n => n.remove());
        }
        d.dataset.done = theme;
      }
    } finally {
      mermaidBusy = false;
      if (mermaidAgain) { const a = mermaidAgain; mermaidAgain = null; renderMermaid(a[0], a[1]); }
    }
  }

  // ---------------------------------------------------------------- mount (Browser)

  /// mount(element, markdown, opts) — setzt das DOM, rendert Mathe (schon in render), bereitet Mermaid lazy vor.
  /// opts wie render, dazu { theme, loader, libURL }. Liefert { headings, lines, ready: Promise } (ready = Diagramme fertig).
  function mount(el, text, opts) {
    opts = opts || {};
    const result = render(text, opts);
    el.classList.add('mk');
    el.innerHTML = result.html;
    // Kaputte Bilder markieren (kein Inline-Handler im HTML).
    el.querySelectorAll('img').forEach(img => {
      const mark = () => img.classList.add('broken');
      if (img.complete && img.naturalWidth === 0) mark(); else img.addEventListener('error', mark, { once: true });
    });
    const ready = renderMermaid(el, { theme: opts.theme, loader: opts.loader, libURL: opts.libURL }).catch(() => {});
    return { headings: result.headings, lines: result.lines, ready };
  }

  // tokenize/renderKatex/safeHTML/safeHref: Vertrag A mit App/Editor (siehe App/Editor/VERTRAEGE.md).
  root.MaTexKern = { render, mount, renderMermaid, tokenize, renderKatex, safeHTML, safeHref };
})(typeof window !== 'undefined' ? window : globalThis);
