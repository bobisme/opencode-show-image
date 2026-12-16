---
name: show-image
description: Show the user an image inline in the OpenCode transcript. Use whenever the user asks to see, show, view, display or preview an image, screenshot, photo, diagram render, chart, generated picture or project art, or when showing an image file would clearly help (e.g. "what does it look like?", after generating or editing an image, or when comparing visual output).
---

# Show an image inline

This OpenCode TUI has the `opencode-show-image` plugin (`/path/to/opencode-show-image`). It draws a fenced code block
whose language is `image` as the picture itself, full size, directly in your reply. The user does not have to expand
anything.

## How

Write the block in your reply text, outside any tool call:

````markdown
```image
/absolute/path/to/picture.png
```
````

- One image per line. Several lines show several images, stacked.
- Accepted: absolute paths, `~/` paths, paths relative to the session's directory, `file://` URLs, http(s) URLs.
- Formats: PNG, JPEG, GIF (first frame), WebP.
- `img` also works as the language. Lines starting with `#` are ignored.
- Prefer absolute paths: relative ones resolve against the session's directory, which may not be where you think.
- Each image is captioned with its path, so don't repeat the path in prose right before it.

## Several images and the viewer

- Several lines in one block show **side by side** in a wrapping grid when each can keep at least 32 columns, so put
  images to compare (before/after, variants) in one block.
- The user can **click** an image to view it full screen: zoom with `+`/`-` or the wheel, pan with the arrows or a
  drag, browse the block with `←`/`→` (or `n`/`p` while zoomed), `o` opens it in the system viewer, `y` copies its
  path, `Esc` or a click outside the picture closes. Mention this when a picture has small detail.

## Rules

- **Check the file exists first** (glob, ls, or reading it) when you are not sure. A missing file shows as a short
  "file not found" line, not an error you will see.
- **Don't wrap the block in another code block**, a quote or a list item: it must be a top-level fence to render.
- **Don't use markdown image syntax** (`![alt](path)`). It does not render in this TUI.
- **To look at an image yourself, read the file** with the read tool. That is separate: reading lets *you* see it;
  the `image` block lets *the user* see it. Do both when you want to describe an image and show it.
- While your reply streams, the block shows as plain code; it becomes the picture once the closing fence arrives.
  That is expected.
- If the user says the image did not appear, check that `"/path/to/opencode-show-image"` is still in the
  `plugins` array of `~/.config/opencode/cli.json` and ask them to restart OpenCode.
