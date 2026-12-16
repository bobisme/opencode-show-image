---
name: svg-render
description: Draw charts, graphs, diagrams and other graphics inline in the OpenCode chat by writing SVG in a ```svg-render block, themed to match the chat. Use when the user asks for a chart, graph, plot, visualisation, diagram, flowchart, timeline, comparison graphic or "show me visually", or when numbers or structure would be clearer as a picture than as a table or prose. Also covers ```dot (Graphviz) blocks for graphs and flowcharts.
---

# Draw graphics inline with ```svg-render

The `opencode-show-image` plugin (`/path/to/opencode-show-image`) turns a fenced code block with the language
`svg-render` into a picture in your reply. You write SVG; the plugin

- swaps `var(--token)` for the user's OpenCode theme colours and terminal font,
- puts the drawing on a **card** (rounded, padded, on the theme's raised surface with a quiet outline),
- scales it so `font-size="14"` matches the chat text, and draws it in place.

The user sees only the picture. A plain ```svg block stays code.

````markdown
```svg-render
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 200" font-family="var(--font)" font-size="14">
  ...
</svg>
```
````

## The look

Aim for a clean dashboard card: a bold title, one muted line saying what to read from it, a small legend if there
is more than one colour, then the chart. Minimal ink: no gridlines unless values must be read off an axis, no
borders around the plot, no 3D, no shadows. Label values directly next to the marks.

- **Don't draw your own card or background.** The plugin adds one. Start your content at x=0, y=0; the padding is
  outside your viewBox. (To draw without the card, put `data-card="none"` on the root `<svg>`.)
- **Type scale:** title 16 bold `var(--fg)`; subtitle 13 `var(--muted)`; row/category labels 14 `var(--fg)`;
  value labels and legend text 13 `var(--muted)`; axis ticks 12 `var(--muted)`. Never below 11.
- **Bars:** 12 tall, ends fully rounded (`rx` = half the height, or half the width for tiny bars), 26 units per
  row. One colour per meaning, not per bar.
- **Legend:** 11×11 swatches with `rx="3"`, label 6 units right, items ~20 units apart.
- **Lines:** data lines 2.5 with `stroke-linejoin="round"`; axis baseline 1 `var(--grid)`; a zero/reference line
  1 `var(--border)`; dashed gridlines if needed `var(--grid)` with `stroke-dasharray="2 4"`.
- **Shapes on the card** (boxes, nodes, chips): fill `var(--panel)`, outline `var(--border)` 1.5, `rx="6"`;
  highlight one with `stroke="var(--accent)"`.
- Use `−` (U+2212) for negative numbers in labels; it lines up with `+`.

## Theme tokens

Write every colour and the font as `var(--name)`. **Never hard-code colours** except for data with inherent colours
(a swatch, a flag).

| Token | Use for |
|---|---|
| `--fg` | Titles, category labels, primary text |
| `--muted` | Subtitles, value labels, legend text, axis ticks, arrows |
| `--faint` | Footnotes, de-emphasised text |
| `--panel` | Fill for boxes and nodes on the card |
| `--border` | Box outlines, zero/reference lines |
| `--grid` | Axis baselines, gridlines (quieter than border) |
| `--accent` | The one highlighted element |
| `--c1` … `--c8` | Data series, in order. c1–c5 are the theme's own hues (blue, purple, green, orange, red in the default theme) |
| `--c1-soft` … `--c8-soft` | Quiet fills of the same hues: areas under lines, bands, highlights behind text |
| `--success` `--warning` `--error` `--info` | Meaning: good/bad, over budget, regressions |
| `--heading` `--link` `--strong` `--code` | The chat's own Markdown colours, to echo nearby text |
| `--surface` `--bg` | The card and chat backgrounds; rarely needed |
| `--font` | The terminal font. Put `font-family="var(--font)"` on the root `<svg>` |

For "better/worse" charts use `--c1` (or `--success`) for good and `--error` for bad. `var(--name, fallback)` works.
`bun /path/to/opencode-show-image/preview.ts --palette` prints the current values.

## Size

- Use `viewBox="0 0 640 H"` for a full-width graphic, narrower (e.g. 400) for small ones. Choose `H` to fit the
  content tightly.
- It is drawn at natural scale and shrinks (text too) if the transcript is narrower, so 640 is a safe maximum width.
  Taller than ~40 rows is capped.
- Keep text inside the viewBox: an end tick label with `text-anchor="middle"` needs half its width of room.

## Writing the SVG

- Compute coordinates yourself. Pick the plot area first (e.g. x 170..600), then map values linearly:
  `x = x0 + (v - min) / (max - min) * (x1 - x0)`; for vertical axes y is inverted. Round to 1 decimal.
- Text `y` is the baseline. For a 12-tall bar at `y = row - 11`, put its label baseline at `row`.
- `text-anchor="end"` for category labels and negative value labels, `"middle"` for ticks and centred text.
- Valid XML: escape `&` as `&amp;` and `<` as `&lt;` in text; quote attributes; close every tag.
- Supported: shapes, paths, text, `<g>`, transforms, gradients, markers, clip paths, opacity, `style="…"`.
  Not supported: `<foreignObject>`, scripts, external images or fonts, animations, CSS variables other than the
  tokens.
- Put a one-line takeaway in prose before the graphic; the picture confirms the point.
- Simplest chart that answers the question: bars to compare, diverging bars for change, lines for time, boxes and
  arrows for flows. Sort bars by value unless the categories have a natural order.

## Check before you show

You can't see what the user sees unless you render it. For anything beyond a trivial graphic, write the SVG to a
scratch file, render it with the plugin's own pipeline (same theme, font, card and width the user last saw), and
read the PNG:

```sh
bun /path/to/opencode-show-image/preview.ts /path/to/scratch/chart.svg -o /path/to/scratch/chart.png
```

Look for clipped or overlapping text, labels off their marks, wrong proportions. Fix, re-render, then paste the
**same SVG** into the ```svg-render block. A parse error shows in the chat as a short `svg-render: …` line.

## Graphs and flowcharts: use ```dot

For anything that is boxes joined by arrows (dependency graphs, pipelines, state machines, call graphs, org charts,
flowcharts), write Graphviz DOT in a ```dot (or ```graphviz) block instead of placing SVG boxes by hand. Graphviz does
the layout; the plugin themes it and puts it on the same card as ```svg-render.

````markdown
```dot
digraph {
  rankdir=LR
  node [shape=box]
  parse -> plan -> build
  build -> test [label="ok"]
  build -> parse [style=dashed, label="retry"]
  test [color="var(--success)"]
}
```
````

- Nodes are filled with the panel colour and outlined, edges and edge labels are muted, the font is the terminal's.
  These are only defaults: set `color`, `fillcolor`, `fontcolor` or `style` yourself to override them.
- Theme tokens work in **quoted** attribute values: `color="var(--c2)"`, `fillcolor="var(--c1-soft)"`.
- `fontsize=14` (Graphviz's default) matches the chat text. Wide graphs shrink to fit, so prefer the default
  top-to-bottom layout for long chains and keep labels short.
- A DOT error shows as a `graphviz: …` line with Graphviz's message. It needs `dot` installed (`graphviz` package).

## Templates

Copy and adapt; they are checked to render cleanly. Data here is illustrative.

### Diverging bars (change per item, better/worse)

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 352" font-family="var(--font)" font-size="14">
  <text x="0" y="16" fill="var(--fg)" font-size="16" font-weight="bold">Cost change per model, Nov vs Oct</text>
  <text x="0" y="38" fill="var(--muted)" font-size="13">List-price USD. Negative is cheaper.</text>
  <g font-size="13">
    <rect x="0" y="54" width="11" height="11" rx="3" fill="var(--c1)"/>
    <text x="17" y="64" fill="var(--muted)">cheaper</text>
    <rect x="84" y="54" width="11" height="11" rx="3" fill="var(--error)"/>
    <text x="101" y="64" fill="var(--muted)">costlier</text>
  </g>
  <!-- scale −40%..+20% over x 170..600: 7.167 per %, zero at 456.7. Rows every 26 from baseline 99. -->
  <line x1="456.7" y1="80" x2="456.7" y2="318" stroke="var(--border)"/>
  <g fill="var(--fg)" text-anchor="end">
    <text x="156" y="99">claude-opus-5-5</text>
    <text x="156" y="125">gpt-5-2-codex</text>
    <text x="156" y="151">claude-sonnet-5-5</text>
    <text x="156" y="177">gemini-3-pro</text>
    <text x="156" y="203">claude-haiku-5-5</text>
    <text x="156" y="229">gpt-5-mini</text>
    <text x="156" y="255">glm-4.7-flash</text>
    <text x="156" y="281">deepseek-v4</text>
    <text x="156" y="307">kimi-k3</text>
  </g>
  <rect x="277.5" y="88" width="179.2" height="12" rx="6" fill="var(--c1)"/>
  <rect x="351.3" y="114" width="105.4" height="12" rx="6" fill="var(--c1)"/>
  <rect x="394.3" y="140" width="62.4" height="12" rx="6" fill="var(--c1)"/>
  <rect x="423.0" y="166" width="33.7" height="12" rx="6" fill="var(--c1)"/>
  <rect x="443.1" y="192" width="13.6" height="12" rx="6" fill="var(--c1)"/>
  <rect x="451.0" y="218" width="5.7" height="12" rx="2.9" fill="var(--c1)"/>
  <rect x="456.7" y="244" width="8.6" height="12" rx="4.3" fill="var(--error)"/>
  <rect x="456.7" y="270" width="31.5" height="12" rx="6" fill="var(--error)"/>
  <rect x="456.7" y="296" width="86.0" height="12" rx="6" fill="var(--error)"/>
  <g fill="var(--muted)" font-size="13">
    <text x="269.5" y="99" text-anchor="end">−25.0%</text>
    <text x="343.3" y="125" text-anchor="end">−14.7%</text>
    <text x="386.3" y="151" text-anchor="end">−8.7%</text>
    <text x="415.0" y="177" text-anchor="end">−4.7%</text>
    <text x="435.1" y="203" text-anchor="end">−1.9%</text>
    <text x="443.0" y="229" text-anchor="end">−0.8%</text>
    <text x="473.3" y="255">+1.2%</text>
    <text x="496.2" y="281">+4.4%</text>
    <text x="550.7" y="307">+12.0%</text>
  </g>
  <line x1="170" y1="322" x2="600" y2="322" stroke="var(--grid)"/>
  <g fill="var(--muted)" font-size="12" text-anchor="middle">
    <text x="170" y="342">−40%</text>
    <text x="241.7" y="342">−30%</text>
    <text x="313.3" y="342">−20%</text>
    <text x="385" y="342">−10%</text>
    <text x="456.7" y="342">0</text>
    <text x="528.3" y="342">+10%</text>
    <text x="600" y="342">+20%</text>
  </g>
</svg>
```

For plain ranked bars (all positive), drop the zero line and legend, start bars at the label column, and colour
them all `var(--c1)`.

### Lines over time

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 282" font-family="var(--font)" font-size="14">
  <text x="0" y="16" fill="var(--fg)" font-size="16" font-weight="bold">Monthly cost by provider</text>
  <text x="0" y="38" fill="var(--muted)" font-size="13">List-price USD, last six months</text>
  <g font-size="13">
    <rect x="0" y="54" width="11" height="11" rx="3" fill="var(--c1)"/>
    <text x="17" y="64" fill="var(--muted)">Anthropic</text>
    <rect x="100" y="54" width="11" height="11" rx="3" fill="var(--c2)"/>
    <text x="117" y="64" fill="var(--muted)">OpenAI</text>
  </g>
  <!-- plot x 44..600, y 90..250; v -> y = 250 - v / 300 * 160 -->
  <g stroke="var(--grid)">
    <line x1="44" y1="250" x2="600" y2="250"/>
    <line x1="44" y1="196.7" x2="600" y2="196.7" stroke-dasharray="2 4"/>
    <line x1="44" y1="143.3" x2="600" y2="143.3" stroke-dasharray="2 4"/>
    <line x1="44" y1="90" x2="600" y2="90" stroke-dasharray="2 4"/>
  </g>
  <g fill="var(--muted)" font-size="12" text-anchor="end">
    <text x="34" y="254">0</text><text x="34" y="200.7">100</text><text x="34" y="147.3">200</text><text x="34" y="94">300</text>
  </g>
  <g fill="var(--muted)" font-size="12" text-anchor="middle">
    <text x="44" y="272">Jul</text><text x="155.2" y="272">Aug</text><text x="266.4" y="272">Sep</text>
    <text x="377.6" y="272">Oct</text><text x="488.8" y="272">Nov</text><text x="600" y="272">Dec</text>
  </g>
  <path d="M44 234 L155.2 221.3 L266.4 208 L377.6 188.3 L488.8 169.1 L600 152.5 L600 250 L44 250 Z" fill="var(--c1-soft)" opacity="0.8"/>
  <polyline points="44,234 155.2,221.3 266.4,208 377.6,188.3 488.8,169.1 600,152.5" fill="none" stroke="var(--c1)" stroke-width="2.5" stroke-linejoin="round"/>
  <polyline points="44,244.7 155.2,241.5 266.4,235.1 377.6,231.9 488.8,222.3 600,215.6" fill="none" stroke="var(--c2)" stroke-width="2.5" stroke-linejoin="round"/>
  <circle cx="600" cy="152.5" r="4" fill="var(--c1)"/>
  <circle cx="600" cy="215.6" r="4" fill="var(--c2)"/>
  <g font-size="13" fill="var(--muted)" text-anchor="end">
    <text x="592" y="140">$183</text>
    <text x="592" y="206">$64</text>
  </g>
</svg>
```

### Boxes and arrows (flows, architecture)

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 624 106" font-family="var(--font)" font-size="14">
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0 L10 5 L0 10 Z" fill="var(--muted)"/>
    </marker>
  </defs>
  <g stroke="var(--border)" stroke-width="1.5" fill="var(--panel)">
    <rect x="0" y="16" width="150" height="56" rx="6"/>
    <rect x="237" y="16" width="150" height="56" rx="6" stroke="var(--accent)"/>
    <rect x="474" y="16" width="150" height="56" rx="6"/>
  </g>
  <g fill="var(--fg)" text-anchor="middle">
    <text x="75" y="42">Session logs</text><text x="312" y="42">UsageEvent</text><text x="549" y="42">Monthly table</text>
  </g>
  <g fill="var(--muted)" font-size="12" text-anchor="middle">
    <text x="75" y="60">6 sources</text><text x="312" y="60">one canonical type</text><text x="549" y="60">priced at display</text>
  </g>
  <g stroke="var(--muted)" stroke-width="1.5" marker-end="url(#arrow)">
    <line x1="152" y1="44" x2="234" y2="44"/>
    <line x1="389" y1="44" x2="471" y2="44"/>
  </g>
  <g fill="var(--muted)" font-size="12" text-anchor="middle">
    <text x="193" y="34">normalise</text><text x="430" y="34">aggregate</text>
  </g>
  <text x="312" y="100" fill="var(--faint)" font-size="12" text-anchor="middle">list prices applied at display time</text>
</svg>
```

## If it does not render

- SVG source shown as code: the plugin isn't loaded. Check that `"/path/to/opencode-show-image"` is in the
  `plugins` array of `~/.config/opencode/cli.json`, that `bun install --production` has been run there (it needs
  `@resvg/resvg-wasm`), and ask the user to restart OpenCode.
- A `svg-render: …` line: the SVG didn't parse or has no size. Fix what the message says and preview again.
- To show an existing image *file*, use an ```image block (see the show-image skill).
