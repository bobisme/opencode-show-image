/**
 * opencode-show-image: draws ```image, ```svg-render and ```dot fenced code blocks as inline pictures in the OpenCode TUI.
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
  type Renderable,
} from "@opentui/core"
import { statSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { dotToSvg } from "./graphviz"
import { ZOOM_STEP, clampView, cropOf, initialView, panBy, zoomAt, type View } from "./zoom"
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
const DOT_LANGUAGES = ["dot", "graphviz"]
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

/** Columns between grid cells. */
const GRID_GAP = 2
/** Narrowest a grid cell may get before images stack instead, in columns. */
const MIN_CELL = 32
/** Most images side by side. */
const MAX_GRID_COLUMNS = 4

/**
 * How many images of a block sit side by side in `available` columns: as many as fit at `MIN_CELL` columns or wider,
 * up to the image count and `MAX_GRID_COLUMNS`.
 */
export function gridColumns(count: number, available: number): number {
  const fit = Math.floor((available + GRID_GAP) / (MIN_CELL + GRID_GAP))
  return Math.max(1, Math.min(count, fit, MAX_GRID_COLUMNS))
}

/** A loaded image the viewer can show. */
export interface ViewerItem {
  readonly label: string
  /** The file path or URL, for opening externally and copying. */
  readonly target: string
  readonly image: NativeImage
}

interface Item {
  readonly ref: Resolved
  readonly frame: BoxRenderable
  image?: ImageRenderable
  native?: NativeImage
}

/** One ```image block: its pictures in a wrapping grid, each optionally captioned. Clicking one opens the viewer. */
class ImageBlock extends BoxRenderable {
  private readonly items: Item[] = []
  private available: number

  constructor(
    private readonly host: RenderContext & CellSource,
    refs: Resolved[],
    private readonly cache: ImageCache,
    private readonly options: Options,
    private readonly colors: { muted: ColorInput; error: ColorInput },
    private readonly open: (items: ViewerItem[], index: number) => void,
  ) {
    super(host, {
      width: "100%",
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "flex-start",
      columnGap: GRID_GAP,
      rowGap: 1,
      marginTop: 1,
      marginBottom: 1,
    })
    this.available = Math.max(1, host.width)
    for (const ref of refs) this.addItem(ref)
    this.layout()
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
    image.onMouseUp = (event) => {
      if (event.button !== 0 || event.isDragging) return
      this.openAt(item)
      event.stopPropagation()
    }
    item.image = image
    frame.add(image)
    if (this.options.caption) this.note(frame, ref.label, this.colors.muted)
    this.cache.get(ref.key, ref.kind === "file" ? ref.file : ref.url).then(
      (native) => {
        if (this.isDestroyed || image.isDestroyed) return
        item.native = native
        image.source = native
        this.layout()
      },
      (error) => {
        if (this.isDestroyed || frame.isDestroyed) return
        frame.remove(image)
        image.destroy()
        item.image = undefined
        const reason = error instanceof Error ? error.message : String(error)
        this.note(frame, `${ref.label}: ${reason}`, this.colors.error, 0)
        this.layout()
      },
    )
  }

  /** Opens the viewer on `item`, browsing the block's loaded images. */
  private openAt(item: Item) {
    const loaded = this.items.filter((entry) => entry.native && entry.image)
    const index = loaded.indexOf(item)
    if (index < 0) return
    this.open(
      loaded.map((entry) => ({
        label: entry.ref.label,
        target: entry.ref.kind === "file" ? entry.ref.file : entry.ref.kind === "url" ? entry.ref.url : entry.ref.label,
        image: entry.native!,
      })),
      index,
    )
  }

  private note(parent: BoxRenderable, content: string, fg: ColorInput, index?: number) {
    const text = new TextRenderable(this.host, { content, fg, attributes: TextAttributes.DIM, wrapMode: "word" })
    parent.add(text, index)
  }

  private layout() {
    const columns = gridColumns(this.items.length, this.available)
    const cell =
      columns === 1 ? this.available : Math.floor((this.available - GRID_GAP * (columns - 1)) / columns)
    for (const item of this.items) {
      item.frame.width = columns === 1 ? "100%" : cell
      this.layoutItem(item, cell)
    }
  }

  private layoutItem(item: Item, available: number) {
    if (!item.image || !item.native) return
    const fitted = fitCells({
      available,
      imageWidth: item.native.width,
      imageHeight: item.native.height,
      cellAspect: item.image.cellAspectRatio,
      cellPixelWidth: cellPixels(this.host)?.width,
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
    this.layout()
  }
}

/** Input mode pushed while the viewer is open, so its keys win over the session's (Esc would interrupt the agent). */
const VIEWER_MODE = "show-image-viewer"

interface ViewerHost extends CellSource {
  readonly root: BoxRenderable
  readonly currentFocusedRenderable?: Renderable | null
  on(event: "resize", listener: () => void): unknown
  off(event: "resize", listener: () => void): unknown
  requestRender(): void
  copyToClipboardOSC52?(text: string): boolean
}

/** Opens a file or URL with the desktop's default application. */
function openExternally(target: string): boolean {
  const command =
    process.platform === "darwin" ? ["open", target] : process.platform === "win32" ? ["explorer", target] : ["xdg-open", target]
  try {
    Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref()
    return true
  } catch {
    return false
  }
}

/**
 * A full-terminal overlay showing one image fitted to the screen. +/- or the wheel zoom, arrows or a drag pan,
 * n/p or ←/→ at full view browse the block, o opens it externally, y copies its path; Esc, q or a click outside the
 * picture closes.
 */
class Viewer {
  private overlay?: BoxRenderable
  private image?: FittedImage
  private header?: TextRenderable
  private hint?: TextRenderable
  private items: ViewerItem[] = []
  private index = 0
  private view: View = { zoom: 1, cx: 0, cy: 0 }
  private drag?: { x: number; y: number; view: View; moved: boolean }
  private notice?: string
  private popMode?: () => void
  private refocus?: Renderable | null
  private readonly relayout = () => this.layout()

  constructor(
    private readonly host: RenderContext & ViewerHost,
    private readonly mode: { push(mode: string): () => void } | undefined,
    private readonly colors: () => { muted: ColorInput; text: ColorInput; background: ColorInput },
    private readonly external: (target: string) => boolean = openExternally,
  ) {}

  get isOpen(): boolean {
    return this.overlay !== undefined
  }

  get zoomed(): boolean {
    return this.view.zoom > 1
  }

  open(items: ViewerItem[], index: number) {
    if (items.length === 0) return
    this.close()
    this.items = items
    this.index = Math.max(0, Math.min(index, items.length - 1))
    const colors = this.colors()
    const overlay = new BoxRenderable(this.host, {
      position: "absolute",
      left: 0,
      top: 0,
      width: "100%",
      height: "100%",
      zIndex: 10_000,
      backgroundColor: colors.background as string,
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: 1,
    })
    overlay.onMouseDown = (event) => {
      if (event.button !== 0) return
      this.drag = { x: event.x, y: event.y, view: this.view, moved: false }
    }
    overlay.onMouseDrag = (event) => this.dragTo(event.x, event.y)
    overlay.onMouseUp = (event) => {
      if (event.button !== 0) return
      event.stopPropagation()
      const drag = this.drag
      // A multiplexer may keep the drag motion to itself and send only the press and release, so a release away
      // from the press is a drag too: pan by the whole distance at once.
      const moved = drag !== undefined && (drag.moved || event.x !== drag.x || event.y !== drag.y)
      if (moved) this.dragTo(event.x, event.y)
      this.drag = undefined
      // Only a click on the backdrop closes; clicks and drags on the picture are for panning.
      if (!moved && !event.isDragging && !this.onImage(event.x, event.y)) this.close()
    }
    overlay.onMouseScroll = (event) => {
      const direction = event.scroll?.direction
      if (direction !== "up" && direction !== "down") return
      event.stopPropagation()
      this.zoomAtPointer(direction === "up" ? ZOOM_STEP : 1 / ZOOM_STEP, event.x, event.y)
    }
    this.header = new TextRenderable(this.host, { content: "", fg: colors.text, wrapMode: "none" })
    this.image = new FittedImage(this.host, this.host, { width: 1, height: 1, fit: "fill", protocol: "auto" })
    this.hint = new TextRenderable(this.host, { content: "", fg: colors.muted, attributes: TextAttributes.DIM })
    overlay.add(this.header)
    overlay.add(this.image)
    overlay.add(this.hint)
    this.overlay = overlay
    this.host.root.add(overlay)
    this.refocus = this.host.currentFocusedRenderable
    this.refocus?.blur()
    this.popMode = this.mode?.push(VIEWER_MODE)
    this.host.on("resize", this.relayout)
    this.show()
  }

  close() {
    const overlay = this.overlay
    if (!overlay) return
    this.overlay = undefined
    this.drag = undefined
    this.host.off("resize", this.relayout)
    this.popMode?.()
    this.popMode = undefined
    this.host.root.remove(overlay)
    overlay.destroyRecursively()
    this.image = this.header = this.hint = undefined
    this.items = []
    const refocus = this.refocus
    this.refocus = undefined
    if (refocus && !refocus.isDestroyed) refocus.focus()
    this.host.requestRender()
  }

  /** Shows the next (1) or previous (-1) image of the block. */
  step(delta: number) {
    if (!this.overlay || this.items.length < 2) return
    this.index = (this.index + delta + this.items.length) % this.items.length
    this.show()
  }

  /** ←/→: pan when zoomed in, otherwise browse. */
  horizontal(delta: number) {
    if (this.zoomed) this.pan(delta * 0.25, 0)
    else this.step(delta)
  }

  vertical(delta: number) {
    if (this.zoomed) this.pan(0, delta * 0.25)
  }

  zoomBy(factor: number) {
    this.setView(this.current && zoomAt(this.view, factor, 0.5, 0.5, this.current.image.width, this.current.image.height))
  }

  resetZoom() {
    if (this.current) this.setView(initialView(this.current.image.width, this.current.image.height))
  }

  openCurrent() {
    const item = this.current
    if (!item) return
    this.flash(this.external(item.target) ? `opened ${item.label}` : "could not open it")
  }

  copyCurrent() {
    const item = this.current
    if (!item) return
    const copied = this.host.copyToClipboardOSC52?.(item.target) ?? false
    this.flash(copied ? "copied its path" : "the terminal cannot copy (no OSC 52)")
  }

  private get current(): ViewerItem | undefined {
    return this.overlay ? this.items[this.index] : undefined
  }

  private pan(dx: number, dy: number) {
    const item = this.current
    if (item) this.setView(panBy(this.view, dx, dy, item.image.width, item.image.height))
  }

  private zoomAtPointer(factor: number, x: number, y: number) {
    const item = this.current
    const image = this.image
    if (!item || !image || image.width <= 0 || image.height <= 0) return
    const fx = Math.min(1, Math.max(0, (x - image.screenX + 0.5) / image.width))
    const fy = Math.min(1, Math.max(0, (y - image.screenY + 0.5) / image.height))
    this.setView(zoomAt(this.view, factor, fx, fy, item.image.width, item.image.height))
  }

  private onImage(x: number, y: number): boolean {
    const image = this.image
    if (!image) return false
    return x >= image.screenX && x < image.screenX + image.width && y >= image.screenY && y < image.screenY + image.height
  }

  private dragTo(x: number, y: number) {
    const drag = this.drag
    const item = this.current
    const image = this.image
    if (!drag || !item || !image || image.width <= 0 || image.height <= 0) return
    if (x !== drag.x || y !== drag.y) drag.moved = true
    if (drag.view.zoom <= 1) return
    // Dragging right by the image's width shows one screenful further left.
    this.setView(
      panBy(drag.view, -(x - drag.x) / image.width, -(y - drag.y) / image.height, item.image.width, item.image.height),
    )
  }

  private setView(view: View | undefined) {
    const item = this.current
    if (!view || !item || !this.image) return
    this.view = clampView(view, item.image.width, item.image.height)
    this.image.crop = cropOf(this.view, item.image.width, item.image.height)
    this.updateText()
    this.host.requestRender()
  }

  private flash(notice: string) {
    this.notice = notice
    this.updateText()
    this.host.requestRender()
  }

  private show() {
    const item = this.current
    if (!item || !this.image) return
    this.notice = undefined
    this.view = initialView(item.image.width, item.image.height)
    this.image.crop = undefined
    this.image.source = item.image
    this.updateText()
    this.layout()
  }

  private updateText() {
    const item = this.current
    if (!item || !this.header || !this.hint) return
    const position = this.items.length > 1 ? `  ·  ${this.index + 1}/${this.items.length}` : ""
    const zoom = this.zoomed ? `  ·  ${Math.round(this.view.zoom * 100)}%` : ""
    this.header.content = `${item.label}  ·  ${item.image.width}×${item.image.height}${zoom}${position}`
    const browse = this.items.length > 1 ? (this.zoomed ? "n/p browse" : "←/→ browse") : undefined
    const keys = [
      this.zoomed ? "arrows or drag pan  ·  0 fit" : "+/- or wheel zoom",
      browse,
      "o open  ·  y copy path",
      "esc close",
    ]
    this.hint.content = this.notice ?? keys.filter(Boolean).join("  ·  ")
  }

  private layout() {
    const item = this.current
    if (!item || !this.image) return
    // Two text lines and their gaps, plus a row of margin top and bottom.
    const fitted = fitCells({
      available: Math.max(1, this.host.width - 4),
      imageWidth: item.image.width,
      imageHeight: item.image.height,
      cellAspect: this.image.cellAspectRatio,
      cellPixelWidth: cellPixels(this.host)?.width,
      maxWidth: Math.max(1, this.host.width - 4),
      maxHeight: Math.max(1, this.host.height - 6),
    })
    this.image.width = fitted.width
    this.image.height = fitted.height
    this.host.requestRender()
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
    /** Names the block in error lines. */
    private readonly kind: string = "svg-render",
    /** Turns the block's source into SVG first, e.g. by running Graphviz. */
    private readonly prepare?: (source: string, snapshot: Snapshot) => Promise<string>,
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
    const key = JSON.stringify([this.kind, this.source, snapshot, this.options.textScale, this.options.maxHeight])
    this.cache
      .get(key, async () => {
        const svg = this.prepare ? await this.prepare(this.source, snapshot) : this.source
        const rendered = await rasterise(svg, snapshot, {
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
          this.showError(`${this.kind}: ${reason}`)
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

    const viewer = new Viewer(renderer as never, context.keymap?.mode, () => {
      const theme = context.theme as unknown as ThemeLike
      const palette = paletteFromTheme(theme, context.themeMode === "light" ? "light" : "dark", "monospace")
      return { muted: palette.muted ?? "#a0a0a0", text: palette.fg ?? "#e0e0e0", background: palette.bg ?? "#1e1e1e" }
    })
    context.keymap?.layer(() => ({
      mode: VIEWER_MODE,
      priority: 1_000,
      commands: [
        { title: "Close image", bind: "escape", run: () => viewer.close() },
        { title: "Close image", bind: "q", run: () => viewer.close() },
        { title: "Pan left or previous image", bind: "left", run: () => viewer.horizontal(-1) },
        { title: "Pan left or previous image", bind: "h", run: () => viewer.horizontal(-1) },
        { title: "Pan right or next image", bind: "right", run: () => viewer.horizontal(1) },
        { title: "Pan right or next image", bind: "l", run: () => viewer.horizontal(1) },
        { title: "Pan up", bind: "up", run: () => viewer.vertical(-1) },
        { title: "Pan up", bind: "k", run: () => viewer.vertical(-1) },
        { title: "Pan down", bind: "down", run: () => viewer.vertical(1) },
        { title: "Pan down", bind: "j", run: () => viewer.vertical(1) },
        { title: "Next image", bind: "n", run: () => viewer.step(1) },
        { title: "Previous image", bind: "p", run: () => viewer.step(-1) },
        { title: "Zoom in", bind: "+", run: () => viewer.zoomBy(ZOOM_STEP) },
        { title: "Zoom in", bind: "=", run: () => viewer.zoomBy(ZOOM_STEP) },
        { title: "Zoom out", bind: "-", run: () => viewer.zoomBy(1 / ZOOM_STEP) },
        { title: "Fit image", bind: "0", run: () => viewer.resetZoom() },
        { title: "Open image externally", bind: "o", run: () => viewer.openCurrent() },
        { title: "Copy image path", bind: "y", run: () => viewer.copyCurrent() },
      ],
    }))
    const openViewer = (items: ViewerItem[], index: number) => viewer.open(items, index)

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
        openViewer,
      )
    }

    const renderSvg: MarkdownCodeBlockRenderer = (block) => {
      if (!block.closed || !block.text.trim()) return undefined
      return new SvgBlock(renderer, block.text, svgCache, snapshot, options, colors())
    }

    const renderDot: MarkdownCodeBlockRenderer = (block) => {
      if (!block.closed || !block.text.trim()) return undefined
      return new SvgBlock(renderer, block.text, svgCache, snapshot, options, colors(), "graphviz", (source, snap) =>
        dotToSvg(source, snap.palette, snap.font.family),
      )
    }

    const unregister = [
      ...LANGUAGES.map((language) => context.markdown.registerCodeBlockRenderer(language, renderImages)),
      ...SVG_LANGUAGES.map((language) => context.markdown.registerCodeBlockRenderer(language, renderSvg)),
      ...DOT_LANGUAGES.map((language) => context.markdown.registerCodeBlockRenderer(language, renderDot)),
    ]
    return () => {
      viewer.close()
      for (const off of unregister) off()
      cache.clear()
      svgCache.clear()
    }
  },
})
