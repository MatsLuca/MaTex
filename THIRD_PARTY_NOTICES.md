# Third-party notices

MaTex includes the following software. All of it is used under the MIT license; the license text is reproduced once
below and applies to each entry with its own copyright line.

| Component | Version | Where | Copyright |
|:--|:--|:--|:--|
| [ProseMirror](https://prosemirror.net): prosemirror-model, -state, -view, -transform, -commands, -history, -keymap, -inputrules, -schema-list, -dropcursor, -gapcursor | see `App/Editor/package.json` | bundled in `App/Sources/Shell/editor.bundle.js` | Copyright (C) 2015-2017 by Marijn Haverbeke and others |
| [prosemirror-tables](https://github.com/ProseMirror/prosemirror-tables) | 1.8.5 | bundled in `editor.bundle.js` | Copyright (C) 2015-2016 by Marijn Haverbeke and others |
| orderedmap, rope-sequence, w3c-keyname (ProseMirror dependencies) | 2.1.1, 1.3.4, 2.2.8 | bundled in `editor.bundle.js` | Copyright (C) 2016 by Marijn Haverbeke and others |
| [KaTeX](https://katex.org) and its fonts | 0.16.9 | `Kern/Sources/MaTexKern/Resources/` | Copyright (c) 2013-2020 Khan Academy and other contributors (full text in `KATEX-LICENSE`) |
| [marked](https://marked.js.org) | 17.0.1 | `Kern/Sources/MaTexKern/Resources/marked.min.js` | Copyright (c) 2018+, MarkedJS; Copyright (c) 2011-2018, Christopher Jeffrey |
| [Mermaid](https://mermaid.js.org) | 11 | `Kern/Sources/MaTexKern/Resources/mermaid.min.js` | Copyright (c) 2014 - 2022 Knut Sveidqvist |

`mermaid.min.js` is the upstream distribution and contains Mermaid's own dependencies (among them d3, dagre,
cytoscape, khroma and DOMPurify), each under its own permissive license (MIT, ISC, BSD, or Apache-2.0 / MPL-2.0 for
DOMPurify). See the [Mermaid repository](https://github.com/mermaid-js/mermaid) for their notices.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
