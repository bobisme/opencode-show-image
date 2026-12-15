/**
 * opencode-show-image: draws ```image fenced code blocks as inline pictures in the OpenCode TUI.
 *
 *     ```image
 *     docs/art/reckon.webp
 *     /abs/path/screenshot.png
 *     ```
 *
 * Each non-empty line is one image: an absolute path, a `~/` path, a path relative to the session's directory, a
 * `file://` URL, or an http(s) URL. OpenTUI's ImageRenderable picks the terminal protocol (kitty, sixel, or a
 * half-block fallback), so this file only resolves paths, caches decoded images, and sizes them to the transcript.
 */
import { Plugin } from "@opencode/plugin/tui"
import {
  BoxRenderable,
  ImageRenderable,
  NativeImage,
  TextAttributes,
  TextRenderable,
  type ColorInput,
  type MarkdownCodeBlockRenderer,
  type RenderContext,
} from "@opentui/core"
import { statSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

interface Options {
  /** Widest an image may be, in terminal columns. */
  readonly maxWidth: number
  /** Tallest an image may be, in terminal rows. */
  readonly maxHeight: number
  /** Show the file name under each image. */
  readonly caption: boolean
}

const DEFAULTS: Options = { maxWidth: 120, maxHeight: 40, caption: true }
const LANGUAGES = ["image", "img"]
const CACHE_LIMIT = 24

function readOptions(raw: Record<string, unknown> | undefined): Options {
  const num = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.trunc(value) : fallback
  return {
    maxWidth: num(raw?.maxWidth, DEFAULTS.maxWidth),
    maxHeight: num(raw?.maxHeight, DEFAULTS.maxHeight),
    caption: typeof raw?.caption === "boolean" ? raw.caption : DEFAULTS.caption,
  }
}

type Resolved =
  | { readonly kind: "file"; readonly label: string; readonly file: string; readonly key: string }
  | { readonly kind: "url"; readonly label: string; readonly url: string; readonly key: string }
  | { readonly kind: "missing"; readonly label: string; readonly reason: string }

/** Turns one line of the block into something loadable, without touching the image bytes. */
export function resolveRef(line: string, base: string): Resolved {
  const label = line
  if (/^https?:\/\//i.test(line)) return { kind: "url", label, url: line, key: `url:${line}` }
  let file: string
  try {
    if (/^file:\/\//i.test(line)) file = fileURLToPath(line)
    else if (line === "~" || line.startsWith("~/")) file = path.join(homedir(), line.slice(1))
    else file = path.resolve(base, line)
  } catch (error) {
    return { kind: "missing", label, reason: error instanceof Error ? error.message : String(error) }
  }
  let info
  try {
    info = statSync(file)
  } catch {
    return { kind: "missing", label, reason: "file not found" }
  }
  if (!info.isFile()) return { kind: "missing", label, reason: "not a file" }
  // mtime and size in the key mean an image rewritten on disk is decoded again.
  return { kind: "file", label, file, key: `file:${file}:${info.mtimeMs}:${info.size}` }
}

/** The lines of a block that name images; blank lines and `#` comments are skipped. */
export function parseBlock(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
}

/**
 * Fits an image of `imageWidth` x `imageHeight` pixels into the space available, in cells. `cellAspect` is a cell's
 * height over its width; `cellPixelWidth`, when the terminal reports it, stops small images being blown up.
 */
export function fitCells(input: {
  available: number
  imageWidth: number
  imageHeight: number
  cellAspect: number
  cellPixelWidth?: number
  maxWidth: number
  maxHeight: number
}): { width: number; height: number } {
  const { imageWidth, imageHeight, cellAspect } = input
  let width = Math.max(1, Math.min(input.available, input.maxWidth))
  if (input.cellPixelWidth && input.cellPixelWidth > 0) {
    width = Math.max(1, Math.min(width, Math.ceil(imageWidth / input.cellPixelWidth)))
  }
  let height = Math.max(1, Math.round((width * imageHeight) / imageWidth / cellAspect))
  if (height > input.maxHeight) {
    height = input.maxHeight
    width = Math.max(1, Math.min(width, Math.round((height * cellAspect * imageWidth) / imageHeight)))
  }
  return { width, height }
}

/** Decoded images shared by every block that shows them; streaming rebuilds blocks often. */
class ImageCache {
  private readonly entries = new Map<string, Promise<NativeImage>>()

  constructor(private readonly owner: unknown) {}

  get(key: string, source: string): Promise<NativeImage> {
    const hit = this.entries.get(key)
    if (hit) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit
    }
    const options = this.owner ? ({ owner: this.owner } as Parameters<typeof NativeImage.load>[1]) : undefined
    const loading = NativeImage.load(source, options)
    loading.catch(() => {
      if (this.entries.get(key) === loading) this.entries.delete(key)
    })
    this.entries.set(key, loading)
    while (this.entries.size > CACHE_LIMIT) {
      const [oldest, promise] = this.entries.entries().next().value!
      this.entries.delete(oldest)
      // Renderables showing it hold their own reference (ImageRenderable retains), so dropping ours is safe.
      promise.then((image) => image.dispose()).catch(() => {})
    }
    return loading
  }

  clear() {
    for (const promise of this.entries.values()) promise.then((image) => image.dispose()).catch(() => {})
    this.entries.clear()
  }
}

interface Item {
  readonly ref: Resolved
  readonly frame: BoxRenderable
  image?: ImageRenderable
  size?: { width: number; height: number }
}

/** One ```image block: a column of pictures, each optionally captioned. */
class ImageBlock extends BoxRenderable {
  private readonly items: Item[] = []
  private available: number

  constructor(
    private readonly host: RenderContext & { resolution?: { width: number; height: number } | null },
    refs: Resolved[],
    private readonly cache: ImageCache,
    private readonly options: Options,
    private readonly colors: { muted: ColorInput; error: ColorInput },
  ) {
    super(host, { width: "100%", flexDirection: "column", marginTop: 1, marginBottom: 1, gap: 1 })
    this.available = Math.max(1, host.width)
    for (const ref of refs) this.addItem(ref)
  }

  private addItem(ref: Resolved) {
    const frame = new BoxRenderable(this.host, { flexDirection: "column", width: "100%" })
    this.add(frame)
    const item: Item = { ref, frame }
    this.items.push(item)
    if (ref.kind === "missing") {
      this.note(frame, `${ref.label}: ${ref.reason}`, this.colors.error)
      return
    }
    const image = new ImageRenderable(this.host, { width: 1, height: 1, fit: "fit", protocol: "auto" })
    item.image = image
    frame.add(image)
    if (this.options.caption) this.note(frame, ref.label, this.colors.muted)
    this.cache.get(ref.key, ref.kind === "file" ? ref.file : ref.url).then(
      (native) => {
        if (this.isDestroyed || image.isDestroyed) return
        item.size = { width: native.width, height: native.height }
        image.source = native
        this.layoutItem(item)
      },
      (error) => {
        if (this.isDestroyed || frame.isDestroyed) return
        frame.remove(image)
        image.destroy()
        item.image = undefined
        const reason = error instanceof Error ? error.message : String(error)
        this.note(frame, `${ref.label}: ${reason}`, this.colors.error, 0)
      },
    )
  }

  private note(parent: BoxRenderable, content: string, fg: ColorInput, index?: number) {
    const text = new TextRenderable(this.host, { content, fg, attributes: TextAttributes.DIM, wrapMode: "word" })
    parent.add(text, index)
  }

  private layoutItem(item: Item) {
    if (!item.image || !item.size) return
    const resolution = this.host.resolution
    const cellPixelWidth = resolution && this.host.width > 0 ? resolution.width / this.host.width : undefined
    const fitted = fitCells({
      available: this.available,
      imageWidth: item.size.width,
      imageHeight: item.size.height,
      cellAspect: item.image.cellAspectRatio,
      cellPixelWidth,
      maxWidth: this.options.maxWidth,
      maxHeight: this.options.maxHeight,
    })
    item.image.width = fitted.width
    item.image.height = fitted.height
  }

  // The renderer width is only a first guess: the transcript has padding and maybe a sidebar, so size again once the
  // block knows its own width.
  protected override onResize(width: number, height: number): void {
    super.onResize(width, height)
    if (width <= 0 || Math.trunc(width) === this.available) return
    this.available = Math.trunc(width)
    for (const item of this.items) this.layoutItem(item)
  }
}

export default Plugin.define({
  id: "opencode-show-image",
  setup(context) {
    const options = readOptions(context.options as Record<string, unknown> | undefined)
    const renderer = context.renderer as unknown as RenderContext & {
      nativeScene?: { resourceContext?: unknown }
      resolution?: { width: number; height: number } | null
    }
    const cache = new ImageCache(renderer.nativeScene?.resourceContext)

    const render: MarkdownCodeBlockRenderer = (block) => {
      // Show the raw fence while it streams; the paths are only complete once it closes.
      if (!block.closed) return undefined
      const lines = parseBlock(block.text)
      if (lines.length === 0) return undefined
      const base = context.location?.directory ?? process.cwd()
      const theme = context.theme as unknown as {
        text?: { muted?: ColorInput; feedback?: { error?: { base?: ColorInput } } }
      }
      const colors = {
        muted: theme.text?.muted ?? "#808080",
        error: theme.text?.feedback?.error?.base ?? "#d75f5f",
      }
      return new ImageBlock(
        renderer,
        lines.map((line) => resolveRef(line, base)),
        cache,
        options,
        colors,
      )
    }

    const unregister = LANGUAGES.map((language) => context.markdown.registerCodeBlockRenderer(language, render))
    return () => {
      for (const off of unregister) off()
      cache.clear()
    }
  },
})
