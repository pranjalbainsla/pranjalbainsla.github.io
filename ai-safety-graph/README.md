# AI Safety Research Graph

An interactive, radial graph of AI safety research: **AI Safety → 8 sub-fields → 34 topics → 152 papers, blogs and posts**. It's a static page (plain HTML/CSS/ES modules, with D3 v7 from a CDN), served by GitHub Pages at `/ai-safety-graph/`.

```
ai-safety-graph/
├── data/
│   ├── ai-safety-research.md   # SOURCE OF TRUTH: edit this
│   └── graph.json              # GENERATED: never hand-edit, but do commit it
├── scripts/build-data.mjs      # md → json parser + validator (Node, zero deps)
├── index.html  style.css  app.js
└── README.md
```

## Rebuild the data

```sh
node ai-safety-graph/scripts/build-data.mjs
```

This prints a sub-field × type table and writes `data/graph.json`. If validation fails (a missing topic, a duplicate ID, a bad type, year or URL), it exits non-zero and leaves `graph.json` untouched. Duplicate URLs produce a warning.

## Preview locally

ES modules and `fetch` don't work over `file://`, so serve the repo over http:

```sh
python3 -m http.server 8000      # from the repo root
open http://localhost:8000/ai-safety-graph/
```

## Add a resource

1. **Read the actual paper, post or blog first.** Summary, limitations and code must come from the source itself. If the authors state no limitations, or you can't confirm them, write `—`.
2. Pick the sub-field (`### X — Name`) and topic. If no topic fits, add a bullet under that sub-field's `Topics:` list:
   `- **I9 New topic name:** one-line description.`
3. Append a row to that sub-field's table, using the next free ID in the topic (after `I3.9` comes `I3.10`). Keep all 10 columns:

   ```
   | I3.10 | Title | Authors | Org1/Org2 | 2026 | paper | 1–2 line summary. | Authors' own limits, or — | Name: https://github.com/… or — | https://… |
   ```

   - **Type:** `paper` = arXiv or conference; `blog` = lab or personal blog (including transformer-circuits.pub); `post` = Alignment Forum or LessWrong.
   - **Org:** separate several orgs with `/`.
   - **Code:** a bare URL, `Name: URL`, or plain text such as `Datasets released`. Use `—` for none.
   - Escape a literal pipe inside a cell as `\|`.
4. Run the build script, fix any errors, preview the page, then commit both the `.md` and `graph.json`.

The hierarchy comes from the ID (`I3.4` → sub-field `I`, topic `I3`). Sub-field colours live in `style.css` as `--sf-<LETTER>`, so a new sub-field letter also needs a colour there.

## Using the graph

- Search, legend and filters live in the **sidebar**. The button at its top (or **[**) closes and reopens it. On narrow screens it's a bottom sheet, closed by default.
- **Hover** (or tap) a node to see its card. **Click** a leaf to open it in a new tab. Click a topic or sub-field to collapse or expand it.
- Press **/** to search by title, author or org. Use ↑/↓ and Enter to jump to a result.
- Filter by sub-field, type, year, org or "has code". Filtered-out leaves fade rather than disappear.
- **Deep links:** `/ai-safety-graph/#I3.4` zooms to that node and opens its card.
- Keyboard: Tab moves through nodes, focus shows the card, Enter opens or toggles, and Esc closes.
