# opencode-show-image

An OpenCode TUI plugin that draws `image` fenced code blocks as pictures, inline in the transcript.

````markdown
```image
docs/art/reckon.webp
~/Pictures/screenshot.png
```
````

Each non-empty line is one image: an absolute path, a `~/` path, a path relative to the session's directory, a
`file://` URL or an http(s) URL. Lines starting with `#` are skipped. `img` works as the fence language too.

OpenTUI's `ImageRenderable` does the drawing, so the terminal protocol is picked automatically: kitty graphics
(kitty, Ghostty, WezTerm), sixel, or a half-block fallback elsewhere. While a reply is still streaming, the fence shows
as plain code; it turns into the image once the closing fence arrives. A missing or undecodable file shows a short
error line instead.

## Install

Clone this repo and add its directory to `plugins` in `~/.config/opencode/cli.json`, then restart OpenCode. No install step is needed: OpenCode supplies the plugin's imports at runtime.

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

| Option      | Default | Meaning                                  |
| ----------- | ------- | ---------------------------------------- |
| `maxWidth`  | `120`   | Widest an image may be, in columns.      |
| `maxHeight` | `40`    | Tallest an image may be, in rows.        |
| `caption`   | `true`  | Show the path under each image.          |

Built against OpenCode 2.5.1 (OpenTUI 0.9.18) and its TypeScript TUI.

## Develop

```sh
bun install
bun test
bun run typecheck
```
