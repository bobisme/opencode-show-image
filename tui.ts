/**
 * opencode-show-image: draws ```image and ```svg-render fenced code blocks as inline pictures in the OpenCode TUI.
 *
 *     ```image
 *     docs/art/reckon.webp
 *     /abs/path/screenshot.png
 *     ```
 *
 * Each non-empty line is one image: an absolute path, a `~/` path, a path relative to the session's directory, a
 * `file://` URL, or an http(s) URL. OpenTUI's ImageRenderable picks the terminal protocol (kitty, sixel, or a
 * half-block fallback), so this file only resolves paths, caches decoded images, and sizes them to the transcript.
 *
 * A ```svg-render block holds SVG source. Its `var(--token)` colours come from the OpenCode theme, its text uses the
 * terminal font, and `font-size: 14` matches the chat text; see svg.ts.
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
import { paletteFromTheme, rasterise, resolveFonts, saveSnapshot, type FontSet, type Snapshot, type ThemeLike } from "./svg"

interface Options {
  /** Widest an image may be, in terminal columns. */
  readonly maxWidth: number
  /** Tallest an image may be, in terminal rows. */
  readonly maxHeight: number
  /** Show the file name under each image. */
  readonly caption: boolean
  /** Font family for SVG text; defaults to the terminal's (Ghostty config), then `monospace`. */
  readonly fontFamily?: string
  /** Extra font files for SVG text, e.g. for glyphs the main font lacks. */
  readonly fontFiles: readonly string[]
  /** Multiplies the SVG text size; 1 makes `font-size: 14` match the chat text. */
  readonly textScale: number
}

const DEFAULTS: Options = { maxWidth: 120, maxHeight: 40, caption: true, fontFiles: [], textScale: 1 }
const LANGUAGES = ["image", "img"]
const SVG_LANGUAGES = ["svg-render"]
/** Used when the terminal does not report its pixel size (e.g. the half-block fallback). */
const FALLBACK_CELL = { width: 9, height: 18 }
const CACHE_LIMIT = 24

function readOptions(raw: Record<string, unknown> | undefined): Options {
  const num = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.trunc(value) : fallback
  return {
    maxWidth: num(raw?.maxWidth, DEFAULTS.maxWidth),
    maxHeight: num(raw?.maxHeight, DEFAULTS.maxHeight),
    caption: typeof raw?.caption === "boolean" ? raw.caption : DEFAULTS.caption,
    fontFamily: typeof raw?.fontFamily === "string" && raw.fontFamily ? raw.fontFamily : undefined,
    fontFiles: Array.isArray(raw?.fontFiles) ? raw.fontFiles.filter((f): f is string => typeof f === "string") : [],
    textScale:
      typeof raw?.textScale === "number" && raw.textScale > 0 && raw.textScale < 10 ? raw.textScale : DEFAULTS.textScale,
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

/** The renderer fields used to work out a cell's pixel size. */
export interface CellSource {
  readonly resolution?: { width: number; height: number } | null
  readonly terminalWidth?: number
  readonly terminalHeight?: number
  readonly width: number
  readonly height: number
}

/**
 * A terminal cell's size in pixels, or null when it cannot be trusted.
 *
 * OpenTUI divides the terminal's reported pixel size (CSI 14t) by its columns and rows. Inside Zellij the reply
 * describes the whole window while the columns and rows are the pane's, so a pane in a vertical split gets cells twice
 * as wide as they are and every image is squashed. Zellij gives no way to tell, so its reply is ignored, and any
 * other result outside the shapes real fonts have (height 1.2 to 3.2 times the width) is treated as wrong too.
 */
export function cellPixels(
  host: CellSource,
  env: Record<string, string | undefined> = process.env,
): { width: number; height: number } | null {
  if (env.ZELLIJ !== undefined) return null
  const resolution = host.resolution
  const columns = host.terminalWidth ?? host.width
  const rows = host.terminalHeight ?? host.height
  if (!resolution || resolution.width <= 0 || resolution.height <= 0 || columns <= 0 || rows <= 0) return null
  const cell = { width: resolution.width / columns, height: resolution.height / rows }
  const aspect = cell.height / cell.width
  return aspect >= 1.2 && aspect <= 3.2 ? cell : null
}

/**
 * An ImageRenderable that reports the trusted cell shape. Native code draws it and fits with its own (possibly wrong)
 * cell shape, so blocks use `fit: "fill"`: fitCells already gave the box the image's shape.
 */
class FittedImage extends ImageRenderable {
  constructor(
    private readonly cellHost: CellSource,
    ctx: RenderContext,
    options: ConstructorParameters<typeof ImageRenderable>[1],
  ) {
    super(ctx, options)
  }

  override get cellAspectRatio(): number {
    // Called during construction, before cellHost is assigned.
    const cell = this.cellHost && cellPixels(this.cellHost)
    return cell ? cell.height / cell.width : FALLBACK_CELL.height / FALLBACK_CELL.width
  }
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
    private readonly host: RenderContext & CellSource,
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
    const image = new FittedImage(this.host, this.host, { width: 1, height: 1, fit: "fill", protocol: "auto" })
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
    const cellPixelWidth = cellPixels(this.host)?.width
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

type Host = RenderContext &
  CellSource & {
    nativeScene?: { resourceContext?: unknown }
  }

interface RenderedSvg {
  readonly image: NativeImage
  readonly columns: number
  readonly rows: number
}

/** Rasterised SVGs keyed by source, look and width; streaming and resizes ask for the same drawing often. */
class SvgCache {
  private readonly entries = new Map<string, Promise<RenderedSvg>>()

  constructor(private readonly owner: unknown) {}

  get(key: string, make: () => Promise<RenderedSvg>): Promise<RenderedSvg> {
    const hit = this.entries.get(key)
    if (hit) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit
    }
    const making = make()
    making.catch(() => {
      if (this.entries.get(key) === making) this.entries.delete(key)
    })
    this.entries.set(key, making)
    while (this.entries.size > CACHE_LIMIT) {
      const [oldest, promise] = this.entries.entries().next().value!
      this.entries.delete(oldest)
      promise.then((rendered) => rendered.image.dispose()).catch(() => {})
    }
    return making
  }

  decode(png: Uint8Array): NativeImage {
    const options = this.owner ? ({ owner: this.owner } as Parameters<typeof NativeImage.decode>[1]) : undefined
    return NativeImage.decode(png, options)
  }

  clear() {
    for (const promise of this.entries.values()) promise.then((rendered) => rendered.image.dispose()).catch(() => {})
    this.entries.clear()
  }
}

/** One ```svg-render block: the drawing, rasterised for the width the transcript gives it. */
class SvgBlock extends BoxRenderable {
  private readonly image: ImageRenderable
  private columns = 0
  private generation = 0
  private errorNote?: TextRenderable

  constructor(
    private readonly host: Host,
    private readonly source: string,
    private readonly cache: SvgCache,
    private readonly snapshot: (columns: number) => Snapshot,
    private readonly options: Options,
    private readonly colors: { muted: ColorInput; error: ColorInput },
  ) {
    super(host, { width: "100%", flexDirection: "column", marginTop: 1, marginBottom: 1 })
    this.image = new ImageRenderable(host, { width: 1, height: 1, fit: "fill", protocol: "auto" })
    this.add(this.image)
    // Layout normally reports the real width first; draw at the renderer width if it never does.
    queueMicrotask(() => {
      if (!this.columns && !this.isDestroyed) this.draw(Math.max(1, Math.min(host.width, this.options.maxWidth)))
    })
  }

  private retries = 0
  private retryTimer?: ReturnType<typeof setTimeout>

  private draw(columns: number) {
    this.columns = columns
    const generation = ++this.generation
    const snapshot = this.snapshot(columns)
    // OpenTUI learns the terminal's pixel size some time after startup, with no event. Until then the cell size is a
    // guess, so redraw once it is known; give up after ~10 s (some terminals never report it).
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (!this.host.resolution) this.waitForResolution()
    const key = JSON.stringify([this.source, snapshot, this.options.textScale, this.options.maxHeight])
    this.cache
      .get(key, async () => {
        const rendered = await rasterise(this.source, snapshot, {
          textScale: this.options.textScale,
          maxRows: this.options.maxHeight,
        })
        return { image: this.cache.decode(rendered.png), columns: rendered.columns, rows: rendered.rows }
      })
      .then(
        (rendered) => {
          if (this.isDestroyed || generation !== this.generation) return
          this.clearError()
          this.image.source = rendered.image
          this.image.width = rendered.columns
          this.image.height = rendered.rows
        },
        (error) => {
          if (this.isDestroyed || generation !== this.generation) return
          const reason = error instanceof Error ? error.message : String(error)
          this.showError(`svg-render: ${reason}`)
        },
      )
  }

  private waitForResolution() {
    if (this.retries >= 40) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.retries++
      if (this.isDestroyed) return
      if (this.host.resolution) this.draw(this.columns)
      else this.waitForResolution()
    }, 250)
  }

  protected override destroySelf(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    super.destroySelf()
  }

  private showError(message: string) {
    this.clearError()
    this.image.width = 0
    this.image.height = 0
    this.errorNote = new TextRenderable(this.host, {
      content: message,
      fg: this.colors.error,
      attributes: TextAttributes.DIM,
      wrapMode: "word",
    })
    this.add(this.errorNote)
  }

  private clearError() {
    if (!this.errorNote) return
    this.remove(this.errorNote)
    this.errorNote.destroy()
    this.errorNote = undefined
  }

  protected override onResize(width: number, height: number): void {
    super.onResize(width, height)
    const columns = Math.max(1, Math.min(Math.trunc(width), this.options.maxWidth))
    if (width <= 0 || columns === this.columns) return
    this.draw(columns)
  }
}

export default Plugin.define({
  id: "opencode-show-image",
  setup(context) {
    const options = readOptions(context.options as Record<string, unknown> | undefined)
    const renderer = context.renderer as unknown as Host
    const cache = new ImageCache(renderer.nativeScene?.resourceContext)
    const svgCache = new SvgCache(renderer.nativeScene?.resourceContext)
    let fonts: FontSet | undefined

    const colors = () => {
      const theme = context.theme as unknown as {
        text?: { muted?: ColorInput; feedback?: { error?: { base?: ColorInput } } }
      }
      return {
        muted: theme.text?.muted ?? "#808080",
        error: theme.text?.feedback?.error?.base ?? "#d75f5f",
      }
    }

    const snapshot = (columns: number): Snapshot => {
      fonts ??= resolveFonts(options.fontFamily, options.fontFiles)
      const cell = cellPixels(renderer) ?? FALLBACK_CELL
      const mode = context.themeMode === "light" ? "light" : "dark"
      const result: Snapshot = {
        palette: paletteFromTheme(context.theme as unknown as ThemeLike, mode, fonts.family),
        mode,
        font: fonts,
        cell,
        columns,
      }
      saveSnapshot(result)
      return result
    }

    const renderImages: MarkdownCodeBlockRenderer = (block) => {
      // Show the raw fence while it streams; the paths are only complete once it closes.
      if (!block.closed) return undefined
      const lines = parseBlock(block.text)
      if (lines.length === 0) return undefined
      const base = context.location?.directory ?? process.cwd()
      return new ImageBlock(
        renderer,
        lines.map((line) => resolveRef(line, base)),
        cache,
        options,
        colors(),
      )
    }

    const renderSvg: MarkdownCodeBlockRenderer = (block) => {
      if (!block.closed || !block.text.trim()) return undefined
      return new SvgBlock(renderer, block.text, svgCache, snapshot, options, colors())
    }

    const unregister = [
      ...LANGUAGES.map((language) => context.markdown.registerCodeBlockRenderer(language, renderImages)),
      ...SVG_LANGUAGES.map((language) => context.markdown.registerCodeBlockRenderer(language, renderSvg)),
    ]
    return () => {
      for (const off of unregister) off()
      cache.clear()
      svgCache.clear()
    }
  },
})
