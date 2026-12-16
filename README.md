# opencode-show-image

An OpenCode TUI plugin that turns fenced code blocks into pictures, inline in the transcript:

- ```` ```image ```` shows image files: screenshots, generated pictures, project art. Several sit side by side, and
  a click opens a full-screen viewer with zoom and pan.
- ```` ```svg-render ```` draws SVG source: charts, diagrams and other graphics an agent writes on the fly, themed to
  match the chat.
- ```` ```dot ```` and ```` ```graphviz ```` lay graphs out with Graphviz, themed the same way.

OpenTUI's `ImageRenderable` does the drawing, so the terminal protocol is picked automatically: kitty graphics
(kitty, Ghostty, WezTerm), sixel, or a half-block fallback elsewhere. It also works inside Zellij, where images
assume cells twice as tall as wide: Zellij reports the whole window's pixel size to every pane, so the real cell
shape cannot be measured there. While a reply is
still streaming, a block shows as plain code; it turns into the picture once its closing fence arrives.

## `image` blocks

````markdown
```image
docs/art/reckon.webp
~/Pictures/screenshot.png
```
````

Each non-empty line is one image: an absolute path, a `~/` path, a path relative to the session's directory, a
`file://` URL or an http(s) URL. Lines starting with `#` are skipped. `img` works as the fence language too. A
missing or undecodable file shows a short error line instead.

Several images in one block sit side by side in a wrapping grid, up to four per row, as long as each keeps at least
32 columns; otherwise they stack.

Click an image to view it full screen, fitted to the terminal, with its name and pixel size:

| Key or mouse | Does |
| --- | --- |
| `+` `-`, wheel | Zoom (the wheel zooms around the pointer) |
| arrows, `hjkl`, drag | Pan while zoomed in |
| `0` | Fit the whole image again |
| `←` `→` at full view, `n` `p` | Previous or next image of the block |
| `o` | Open in the system image viewer |
| `y` | Copy the path or URL (OSC 52) |
| `Esc`, `q`, click outside the picture | Close |

While it is open the viewer has its own input mode, so `Esc` closes it rather than interrupting the agent. Clicks
and drags on the picture never close it, so dragging to pan is safe.

## `svg-render` blocks

````markdown
```svg-render
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 120" font-family="var(--font)" font-size="14">
  <rect x="8" y="8" width="300" height="24" rx="3" fill="var(--c1)"/>
  <text x="8" y="60" fill="var(--fg)">Text at the chat's own size</text>
</svg>
```
````

The plugin rasterises the SVG with [resvg](https://github.com/linebender/resvg) (WASM) and makes it look like part
of the chat:

- **Theme colours.** `var(--name)` is replaced with the current OpenCode theme: text `--fg`, `--muted`, `--faint`;
  surfaces `--surface` (the card), `--panel` (shapes on it), `--bg`; lines `--border`, `--grid`; `--accent`; status
  `--success`, `--warning`, `--error`, `--info`; the chat's Markdown colours `--heading`, `--link`, `--strong`,
  `--code`; and data series `--c1`…`--c8` with quiet variants `--c1-soft`…`--c8-soft`. Series come from step 400 of
  the theme's categorical hues, then its syntax colours, so they are always distinct and on-theme.
  `var(--x, fallback)` works too.
- **A card.** Each drawing is framed like a dashboard card: padded, rounded, on the theme's raised surface with a
  quiet outline. Authors draw only the content, from (0, 0). `data-card="none"` on the root `<svg>` opts out.
- **Terminal font.** `--font` and every generic family (`sans-serif`, `monospace`, …) map to the terminal's font,
  read from Ghostty's config and found with fontconfig (`fc-match`), or set with the `fontFamily` option.
- **Text size.** The drawing is scaled so `font-size: 14` matches the chat text, using the terminal's cell size and
  the font's line metrics. Wider drawings shrink to fit the transcript; taller ones are capped at `maxHeight` rows.
- **Transparent background**, so it sits on the chat background.

A parse error shows a short `svg-render: …` line instead of the picture. Ordinary ```` ```svg ```` blocks are left as
code.

## `dot` and `graphviz` blocks

````markdown
```dot
digraph {
  rankdir=LR
  node [shape=box]
  parse -> plan -> build -> test
  test [color="var(--success)"]
}
```
````

[Graphviz](https://graphviz.org) (`dot`, which must be on `PATH`) lays the graph out as SVG, and the result goes
through the `svg-render` pipeline: the same card, terminal font and chat-sized text. Graph, node and edge defaults
come from the theme (filled panel-coloured nodes, muted edges, transparent background); they are passed as
command-line defaults, so any attribute the graph sets itself wins. `var(--token)` works in quoted attribute values.
A DOT error shows a short `graphviz: …` line with Graphviz's message.

### Preview

`preview.ts` renders SVG through the same pipeline, using the theme, font and width the plugin last saved (in
`~/.cache/opencode-show-image/snapshot.json`), so an agent can check a drawing before showing it:

```sh
bun preview.ts chart.svg -o chart.png      # on the chat background colour
bun preview.ts chart.svg --transparent
bun preview.ts --palette                   # print the token values
```

### Agent skill

The plugin works best with a skill that teaches the agent the tokens, sizes and a few templates. Put a `SKILL.md` in
`~/.config/opencode/skills/svg-render/` so only OpenCode loads it; see [`skills/`](skills/) for the ones used with
this plugin.

## Install

Clone this repo, install its one runtime dependency (the resvg WASM build), and add the directory to `plugins` in
`~/.config/opencode/cli.json`, then restart OpenCode:

```sh
git clone https://github.com/bobisme/opencode-show-image
cd opencode-show-image && bun install --production
```

```json
{
  "plugins": ["/path/to/opencode-show-image"]
}
```

Options use the object form:

```json
{
  "plugins": [
    { "package": "/path/to/opencode-show-image", "options": { "maxWidth": 100, "maxHeight": 30, "caption": false } }
  ]
}
```

| Option       | Default        | Meaning                                                                 |
| ------------ | -------------- | ----------------------------------------------------------------------- |
| `maxWidth`   | `120`          | Widest a picture may be, in columns.                                    |
| `maxHeight`  | `40`           | Tallest a picture may be, in rows.                                      |
| `caption`    | `true`         | Show the path under each `image`.                                       |
| `fontFamily` | terminal font  | Font family for SVG text (Ghostty's `font-family`, else `monospace`).   |
| `fontFiles`  | `[]`           | Extra font files for SVG text, e.g. for glyphs the main font lacks.     |
| `textScale`  | `1`            | Multiplies SVG text size, if 14 does not quite match your chat text.    |

Built against OpenCode 2.5.1 (OpenTUI 0.9.18) and its TypeScript TUI.

## Develop

```sh
bun install
bun test
bun run typecheck
```
