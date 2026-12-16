import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  ImageRenderable,
  MarkdownRenderable,
  SyntaxStyle,
  createMarkdownCodeBlockRenderer,
  type MarkdownCodeBlockRenderer,
  type Renderable,
} from "@opentui/core"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { deflateSync } from "node:zlib"
import path from "node:path"
import plugin, { cellPixels, fitCells, gridColumns, parseBlock, resolveRef } from "./tui"

/** A minimal RGBA PNG, so the test needs no image fixtures checked in. */
function png(width: number, height: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (bytes: Uint8Array) => {
    let c = 0xffffffff
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)))
    return out
  }
  const header = new Uint8Array(13)
  const hv = new DataView(header.buffer)
  hv.setUint32(0, width)
  hv.setUint32(4, height)
  header.set([8, 6, 0, 0, 0], 8)
  const rows = new Uint8Array(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4)
    for (let x = 0; x < width; x++) rows.set([x * 8, y * 8, 128, 255], row + 1 + x * 4)
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(rows))),
    chunk("IEND", new Uint8Array()),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const part of parts) out.set(part, (offset += part.length) - part.length)
  return out
}

let dir: string
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "show-image-"))
  writeFileSync(path.join(dir, "wide.png"), png(32, 16))
  writeFileSync(path.join(dir, "tall.png"), png(16, 32))
  // The plugin saves a theme snapshot for the preview script; keep it out of the real cache.
  process.env.XDG_CACHE_HOME = path.join(dir, "cache")
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("parseBlock", () => {
  test("keeps paths, drops blanks and comments", () => {
    expect(parseBlock("  a.png \n\n# note\n/b.jpg\n")).toEqual(["a.png", "/b.jpg"])
  })
})

describe("resolveRef", () => {
  test("relative paths resolve against the base directory", () => {
    const ref = resolveRef("wide.png", dir)
    expect(ref.kind).toBe("file")
    if (ref.kind === "file") expect(ref.file).toBe(path.join(dir, "wide.png"))
  })
  test("missing files and directories are reported", () => {
    expect(resolveRef("nope.png", dir)).toMatchObject({ kind: "missing", reason: "file not found" })
    expect(resolveRef(dir, dir)).toMatchObject({ kind: "missing", reason: "not a file" })
  })
  test("URLs pass through", () => {
    expect(resolveRef("https://example.com/x.png", dir)).toMatchObject({ kind: "url" })
  })
  test("file URLs become paths", () => {
    const ref = resolveRef(`file://${dir}/wide.png`, "/")
    expect(ref.kind).toBe("file")
  })
})

describe("fitCells", () => {
  const base = { cellAspect: 2, maxWidth: 120, maxHeight: 40 }
  test("fills the width and keeps the aspect ratio", () => {
    // 200x100 px at 2:1 cells is 2:1 in pixels, so 80 cols -> 80 * 100/200 / 2 = 20 rows.
    expect(fitCells({ ...base, available: 80, imageWidth: 200, imageHeight: 100 })).toEqual({ width: 80, height: 20 })
  })
  test("caps tall images by height and narrows them", () => {
    const fitted = fitCells({ ...base, available: 100, imageWidth: 100, imageHeight: 1000 })
    expect(fitted.height).toBe(40)
    expect(fitted.width).toBe(8)
  })
  test("does not blow small images up past their pixel size", () => {
    const fitted = fitCells({ ...base, available: 100, imageWidth: 40, imageHeight: 40, cellPixelWidth: 10 })
    expect(fitted).toEqual({ width: 4, height: 2 })
  })
  test("respects maxWidth", () => {
    expect(fitCells({ ...base, available: 300, imageWidth: 2000, imageHeight: 100 }).width).toBe(120)
  })
})

describe("gridColumns", () => {
  test("one image always takes a single column", () => {
    expect(gridColumns(1, 200)).toBe(1)
  })
  test("puts images side by side while each cell keeps 32 columns", () => {
    expect(gridColumns(2, 66)).toBe(2)
    expect(gridColumns(2, 65)).toBe(1)
    expect(gridColumns(3, 87)).toBe(2)
    expect(gridColumns(3, 120)).toBe(3)
  })
  test("never uses more than four columns", () => {
    expect(gridColumns(9, 400)).toBe(4)
  })
})

describe("cellPixels", () => {
  // 100 x 50 cells of 9 x 18 px.
  const host = { resolution: { width: 900, height: 900 }, terminalWidth: 100, terminalHeight: 50, width: 100, height: 40 }
  test("divides the pixel size by the terminal's columns and rows, not the render area", () => {
    expect(cellPixels(host, {})).toEqual({ width: 9, height: 18 })
  })
  test("is unknown without a pixel size", () => {
    expect(cellPixels({ ...host, resolution: null }, {})).toBeNull()
    expect(cellPixels({ ...host, resolution: { width: 0, height: 0 } }, {})).toBeNull()
  })
  test("ignores Zellij, whose pixel size is the whole window's", () => {
    expect(cellPixels(host, { ZELLIJ: "0" })).toBeNull()
  })
  test("rejects cell shapes no font has", () => {
    // A pane half the window's width, as a multiplexer that is not detected would report it: square cells.
    expect(cellPixels({ ...host, resolution: { width: 1800, height: 900 } }, {})).toBeNull()
    expect(cellPixels({ ...host, resolution: { width: 300, height: 900 } }, {})).toBeNull()
  })
})

describe("plugin in a headless renderer", () => {
  let setup: TestRendererSetup
  beforeAll(async () => {
    setup = await createTestRenderer({ width: 80, height: 40 })
  })
  afterAll(async () => {
    await setup.dispose()
  })

  test("draws a closed ```image fence as an image, with a caption and an error line", async () => {
    const renderers: Record<string, MarkdownCodeBlockRenderer> = {}
    const context = {
      options: {},
      renderer: setup.renderer,
      location: { directory: dir },
      theme: {},
      markdown: {
        registerCodeBlockRenderer(language: string, render: MarkdownCodeBlockRenderer) {
          renderers[language] = render
          return () => delete renderers[language]
        },
      },
    }
    const cleanup = await plugin.setup(context as never)
    expect(Object.keys(renderers).sort()).toEqual(["dot", "graphviz", "image", "img", "svg-render"])

    const style = SyntaxStyle.fromStyles({}, (setup.renderer as never as { nativeScene: never }).nativeScene)
    const markdown = new MarkdownRenderable(setup.renderer, {
      width: "100%",
      syntaxStyle: style,
      content: "Before\n\n```image\nwide.png\nmissing.png\n```\n\nAfter\n",
      renderBlock: createMarkdownCodeBlockRenderer(renderers),
    })
    setup.renderer.root.add(markdown)

    const images = () => {
      const found: ImageRenderable[] = []
      const walk = (node: Renderable) => {
        if (node instanceof ImageRenderable) found.push(node)
        for (const child of node.getChildren() as Renderable[]) walk(child)
      }
      walk(markdown)
      return found
    }
    // Decoding runs off the render loop, so wait in real time rather than render passes.
    const deadline = Date.now() + 3_000
    while (!(images().length === 1 && images()[0]!.image !== null) && Date.now() < deadline) {
      await setup.renderOnce()
      await Bun.sleep(10)
    }
    await setup.renderOnce()
    const image = images()[0]!
    // 32x16 px, 2:1 cells, no pixel resolution in the test terminal: 80 cols wide -> 20 rows.
    expect(image.width).toBeGreaterThan(1)
    expect(image.height).toBe(Math.round((image.width * 16) / 32 / image.cellAspectRatio))

    const frame = setup.captureCharFrame()
    expect(frame).toContain("Before")
    expect(frame).toContain("wide.png")
    expect(frame).toContain("missing.png: file not found")
    expect(frame).toContain("After")
    expect(frame).not.toContain("```")

    markdown.destroy()
    if (typeof cleanup === "function") await cleanup()
    expect(Object.keys(renderers)).toEqual([])
  })

  test("lays images side by side, and a click opens a viewer that browses and closes", async () => {
    const renderers: Record<string, MarkdownCodeBlockRenderer> = {}
    let layer: (() => { mode?: string; commands?: readonly { bind?: string | false; run: () => unknown }[] }) | undefined
    const modes: string[] = []
    const cleanup = await plugin.setup({
      options: {},
      renderer: setup.renderer,
      location: { directory: dir },
      theme: {},
      themeMode: "dark",
      keymap: {
        layer: (factory: NonNullable<typeof layer>) => (layer = factory),
        mode: {
          push(mode: string) {
            modes.push(mode)
            return () => modes.splice(modes.lastIndexOf(mode), 1)
          },
        },
      },
      markdown: {
        registerCodeBlockRenderer(language: string, render: MarkdownCodeBlockRenderer) {
          renderers[language] = render
          return () => delete renderers[language]
        },
      },
    } as never)
    const press = (bind: string) => layer!().commands!.find((command) => command.bind === bind)!.run()
    expect(layer!().mode).toBe("show-image-viewer")

    const style = SyntaxStyle.fromStyles({}, (setup.renderer as never as { nativeScene: never }).nativeScene)
    const markdown = new MarkdownRenderable(setup.renderer, {
      width: "100%",
      syntaxStyle: style,
      content: "```image\nwide.png\ntall.png\n```\n",
      renderBlock: createMarkdownCodeBlockRenderer(renderers),
    })
    setup.renderer.root.add(markdown)
    const images = () => {
      const found: ImageRenderable[] = []
      const walk = (node: Renderable) => {
        if (node instanceof ImageRenderable) found.push(node)
        for (const child of node.getChildren() as Renderable[]) walk(child)
      }
      walk(setup.renderer.root)
      return found
    }
    const deadline = Date.now() + 3_000
    while (!images().every((image) => image.image !== null && image.width > 1) && Date.now() < deadline) {
      await setup.renderOnce()
      await Bun.sleep(10)
    }
    await setup.renderOnce()

    // 80 columns fit two 32+ column cells: same row, different columns.
    const [wide, tall] = images()
    expect(wide!.screenY).toBe(tall!.screenY)
    expect(tall!.screenX).toBeGreaterThan(wide!.screenX + wide!.width)
    expect(wide!.width).toBeLessThanOrEqual(39)

    await setup.mockMouse.click(wide!.screenX + 1, wide!.screenY + 1)
    await setup.renderOnce()
    expect(modes).toEqual(["show-image-viewer"])
    expect(images()).toHaveLength(3)
    let frame = setup.captureCharFrame()
    expect(frame).toContain("wide.png  ·  32×16  ·  1/2")
    expect(frame).toContain("+/- or wheel zoom  ·  ←/→ browse")
    expect(frame).toContain("esc close")

    // Zoom crops the image; arrows then pan instead of browsing, and 0 fits it again.
    const viewerImage = images()[2]!
    press("+")
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("wide.png  ·  32×16  ·  150%  ·  1/2")
    expect(viewerImage.crop).toEqual({ left: 6, top: 3, width: 21, height: 11 })
    press("right")
    await setup.renderOnce()
    expect(viewerImage.crop!.left).toBeGreaterThan(6)
    expect(setup.captureCharFrame()).toContain("1/2")
    press("0")
    await setup.renderOnce()
    expect(viewerImage.crop).toBeUndefined()
    // The wheel zooms around the pointer: at the image's left edge the crop stays at the left.
    await setup.mockMouse.scroll(viewerImage.screenX, viewerImage.screenY + 1, "up")
    await setup.renderOnce()
    expect(viewerImage.crop?.left).toBe(0)
    press("0")

    press("right")
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("tall.png  ·  16×32  ·  2/2")
    press("right")
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("wide.png  ·  32×16  ·  1/2")

    press("escape")
    await setup.renderOnce()
    expect(modes).toEqual([])
    expect(images()).toHaveLength(2)
    expect(setup.captureCharFrame()).not.toContain("esc close")

    await setup.mockMouse.click(tall!.screenX + 1, tall!.screenY + 1)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("tall.png  ·  16×32  ·  2/2")
    const shown = images()[2]!
    const centre = { x: shown.screenX + Math.floor(shown.width / 2), y: shown.screenY + Math.floor(shown.height / 2) }

    // Clicking the picture keeps the viewer open.
    await setup.mockMouse.click(centre.x, centre.y)
    await setup.renderOnce()
    expect(modes).toEqual(["show-image-viewer"])

    // A drag on the picture pans instead of closing, also when only the press and release arrive (as in Zellij).
    press("+")
    press("+")
    await setup.renderOnce()
    const before = shown.crop!
    await setup.mockMouse.pressDown(centre.x, centre.y)
    await setup.mockMouse.release(centre.x, centre.y - 4)
    await setup.renderOnce()
    expect(modes).toEqual(["show-image-viewer"])
    expect(shown.crop!.top).toBeGreaterThan(before.top)
    await setup.mockMouse.drag(centre.x, centre.y, centre.x, centre.y + 4)
    await setup.renderOnce()
    expect(modes).toEqual(["show-image-viewer"])
    expect(shown.crop!.top).toBeLessThanOrEqual(before.top)

    // A click on the backdrop closes it.
    await setup.mockMouse.click(0, 0)
    await setup.renderOnce()
    expect(modes).toEqual([])
    expect(images()).toHaveLength(2)

    markdown.destroy()
    if (typeof cleanup === "function") await cleanup()
  })

  test("draws a closed ```svg-render fence, and reports SVG errors in place", async () => {
    const renderers: Record<string, MarkdownCodeBlockRenderer> = {}
    const cleanup = await plugin.setup({
      options: {},
      renderer: setup.renderer,
      location: { directory: dir },
      theme: {},
      themeMode: "dark",
      markdown: {
        registerCodeBlockRenderer(language: string, render: MarkdownCodeBlockRenderer) {
          renderers[language] = render
          return () => delete renderers[language]
        },
      },
    } as never)

    const style = SyntaxStyle.fromStyles({}, (setup.renderer as never as { nativeScene: never }).nativeScene)
    const markdown = new MarkdownRenderable(setup.renderer, {
      width: "100%",
      syntaxStyle: style,
      content: [
        "Chart:",
        "",
        "```svg-render",
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 70"><rect width="280" height="70" fill="var(--c1)"/></svg>',
        "```",
        "",
        "```svg-render",
        "<svg",
        "```",
        "",
        "Done",
      ].join("\n"),
      renderBlock: createMarkdownCodeBlockRenderer(renderers),
    })
    setup.renderer.root.add(markdown)

    const images = () => {
      const found: ImageRenderable[] = []
      const walk = (node: Renderable) => {
        if (node instanceof ImageRenderable) found.push(node)
        for (const child of node.getChildren() as Renderable[]) walk(child)
      }
      walk(markdown)
      return found
    }
    const drawn = () => images().filter((image) => image.image !== null)
    const deadline = Date.now() + 3_000
    while (!(drawn().length === 1 && setup.captureCharFrame().includes("svg-render:")) && Date.now() < deadline) {
      await setup.renderOnce()
      await Bun.sleep(10)
    }
    await setup.renderOnce()

    // Test terminal: no pixel size, so the 9x18 fallback cell. Natural width 280 * zoom fits in 80 columns.
    const image = drawn()[0]!
    expect(image.width).toBeGreaterThan(10)
    expect(image.width).toBeLessThanOrEqual(80)
    expect(image.height).toBeGreaterThan(1)
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Chart:")
    expect(frame).toContain("svg-render:")
    expect(frame).toContain("Done")
    expect(frame).not.toContain("<svg")

    markdown.destroy()
    if (typeof cleanup === "function") await cleanup()
  })

  test.skipIf(Bun.which("dot") === null)("draws ```dot fences with Graphviz, and reports DOT errors in place", async () => {
    const renderers: Record<string, MarkdownCodeBlockRenderer> = {}
    const cleanup = await plugin.setup({
      options: {},
      renderer: setup.renderer,
      location: { directory: dir },
      theme: {},
      themeMode: "dark",
      markdown: {
        registerCodeBlockRenderer(language: string, render: MarkdownCodeBlockRenderer) {
          renderers[language] = render
          return () => delete renderers[language]
        },
      },
    } as never)
    const style = SyntaxStyle.fromStyles({}, (setup.renderer as never as { nativeScene: never }).nativeScene)
    const markdown = new MarkdownRenderable(setup.renderer, {
      width: "100%",
      syntaxStyle: style,
      content: "Graph:\n\n```dot\ndigraph { a -> b }\n```\n\n```graphviz\ndigraph { a -> }\n```\n\nDone\n",
      renderBlock: createMarkdownCodeBlockRenderer(renderers),
    })
    setup.renderer.root.add(markdown)
    const drawn = () => {
      const found: ImageRenderable[] = []
      const walk = (node: Renderable) => {
        if (node instanceof ImageRenderable && node.image !== null) found.push(node)
        for (const child of node.getChildren() as Renderable[]) walk(child)
      }
      walk(markdown)
      return found
    }
    const deadline = Date.now() + 5_000
    while (!(drawn().length === 1 && setup.captureCharFrame().includes("graphviz:")) && Date.now() < deadline) {
      await setup.renderOnce()
      await Bun.sleep(10)
    }
    await setup.renderOnce()

    // A two-node top-down graph is taller than wide.
    const image = drawn()[0]!
    expect(image.height * 2).toBeGreaterThan(image.width)
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Graph:")
    expect(frame).toMatch(/graphviz: .*syntax error/i)
    expect(frame).toContain("Done")
    expect(frame).not.toContain("digraph")

    markdown.destroy()
    if (typeof cleanup === "function") await cleanup()
  })

  test("an unclosed fence falls back to the default code block", () => {
    const render = { current: undefined as MarkdownCodeBlockRenderer | undefined }
    plugin.setup({
      options: {},
      renderer: setup.renderer,
      location: { directory: dir },
      theme: {},
      markdown: {
        registerCodeBlockRenderer: (_: string, r: MarkdownCodeBlockRenderer) => ((render.current = r), () => {}),
      },
    } as never)
    const result = render.current!({ closed: false, text: "wide.png" } as never, {} as never)
    expect(result).toBeUndefined()
  })
})
