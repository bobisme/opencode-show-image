/**
 * The SVG half of opencode-show-image: theme tokens, font discovery, and rasterising with resvg (WASM).
 *
 * Shared by the TUI plugin (tui.ts) and the preview script (preview.ts), so an agent can render exactly what the
 * user will see and look at it.
 */
import { initWasm, Resvg } from "@resvg/resvg-wasm"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

/** SVG `font-size` that matches the chat's own text. Everything else in the drawing scales with it. */
export const BASE_FONT_SIZE = 14

/** Token name (without `--`) to CSS colour or font value. */
export type Palette = Readonly<Record<string, string>>

/** Everything that decides how a drawing looks, besides its source. Saved for the preview script. */
export interface Snapshot {
  readonly palette: Palette
  readonly mode: "dark" | "light"
  readonly font: FontSet
  /** Terminal cell size in pixels. */
  readonly cell: { readonly width: number; readonly height: number }
  /** Transcript width available to a drawing, in columns. */
  readonly columns: number
}

export interface FontSet {
  /** The family name resvg should use, as the font files name it. */
  readonly family: string
  readonly files: readonly string[]
  /** Line height over em size, from the regular face; turns a cell height into a text size. */
  readonly lineRatio: number
}

// ---------------------------------------------------------------------------------------------------------------
// Palette

type RGBALike = { readonly r: number; readonly g: number; readonly b: number; readonly a?: number }
type Scale = Readonly<Record<number, RGBALike>>
/** The parts of OpenCode's ResolvedTheme this file reads. Everything is optional so a partial theme still works. */
export interface ThemeLike {
  readonly text?: {
    readonly base?: RGBALike
    readonly muted?: RGBALike
    readonly faint?: RGBALike
    readonly feedback?: Partial<Record<"error" | "warning" | "success" | "info", { readonly base?: RGBALike }>>
  }
  readonly background?: {
    readonly base?: RGBALike
    readonly raised?: { readonly base?: RGBALike; readonly high?: RGBALike }
  }
  readonly border?: { readonly base?: RGBALike }
  readonly categorical?: readonly Scale[]
  readonly hue?: { readonly accent?: Scale; readonly interactive?: Scale }
  readonly syntax?: Readonly<Record<string, RGBALike | undefined>>
  readonly markdown?: Readonly<Record<string, RGBALike | undefined>>
}

/** `a` moved toward `b` by `t` (0..1), both #rrggbb. */
export function mix(a: string, b: string, t: number): string {
  const parse = (value: string) => [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16))
  const [x, y] = [parse(a), parse(b)]
  if (x.some(Number.isNaN) || y.some(Number.isNaN)) return a
  return `#${x
    .map((channel, i) =>
      Math.round(channel + (y[i]! - channel) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`
}

export function hex(color: RGBALike | undefined): string | undefined {
  if (!color) return undefined
  const byte = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0")
  const alpha = color.a === undefined || color.a >= 1 ? "" : byte(color.a)
  return `#${byte(color.r)}${byte(color.g)}${byte(color.b)}${alpha}`
}

const DARK_FALLBACK: Palette = {
  fg: "#e0e0e0",
  muted: "#a0a0a0",
  faint: "#6c6c6c",
  bg: "#1e1e1e",
  surface: "#2a2a2a",
  border: "#4a4a4a",
  accent: "#7aa2f7",
  success: "#9ece6a",
  warning: "#e0af68",
  error: "#f7768e",
  info: "#7dcfff",
}

const SERIES_FALLBACK = ["#7aa2f7", "#9ece6a", "#e0af68", "#f7768e", "#bb9af7", "#7dcfff", "#ff9e64", "#73daca"]
const SERIES_COUNT = 8

/**
 * Builds the `var(--name)` table from an OpenCode theme.
 *
 * OpenCode hue scales run 100..900 and put the saturated colour at 400 in both modes (lower steps are greyed-out
 * tints in dark themes), so series and accent read step 400. Series past the theme's categorical hues borrow the
 * syntax colours the chat already shows, so every series is still a distinct, on-theme hue.
 */
export function paletteFromTheme(theme: ThemeLike | undefined, mode: "dark" | "light", font: string): Palette {
  const categorical = theme?.categorical ?? []
  const fg = hex(theme?.text?.base) ?? DARK_FALLBACK.fg!
  const muted = hex(theme?.text?.muted) ?? DARK_FALLBACK.muted!
  const bg = hex(theme?.background?.base) ?? DARK_FALLBACK.bg!
  const surface = hex(theme?.background?.raised?.base) ?? DARK_FALLBACK.surface!
  const border = hex(theme?.border?.base) ?? DARK_FALLBACK.border!
  const faintTheme = hex(theme?.text?.faint)
  // Many themes alias faint to muted; keep a visible step between them.
  const faint = faintTheme && faintTheme !== muted ? faintTheme : mix(muted, bg, 0.35)

  const series: string[] = []
  for (const scale of categorical) {
    const color = hex(scale[400])
    if (color && !series.includes(color)) series.push(color)
  }
  for (const name of ["operator", "type", "variable", "function", "keyword", "string"]) {
    const color = hex(theme?.syntax?.[name])
    if (color && !series.includes(color)) series.push(color)
  }
  for (const color of SERIES_FALLBACK) if (!series.includes(color)) series.push(color)

  const palette: Record<string, string> = {
    fg,
    muted,
    faint,
    bg,
    surface,
    border,
    // Shapes on the card (boxes, nodes, chips): one step up from the card surface.
    panel: hex(theme?.background?.raised?.high) ?? mix(surface, fg, 0.06),
    // Gridlines and card outlines: present but quieter than `border`.
    grid: mix(border, surface, 0.5),
    accent: hex(theme?.hue?.accent?.[400]) ?? series[0]!,
    success: hex(theme?.text?.feedback?.success?.base) ?? DARK_FALLBACK.success!,
    warning: hex(theme?.text?.feedback?.warning?.base) ?? DARK_FALLBACK.warning!,
    error: hex(theme?.text?.feedback?.error?.base) ?? DARK_FALLBACK.error!,
    info: hex(theme?.text?.feedback?.info?.base) ?? DARK_FALLBACK.info!,
    // The chat's own Markdown colours, for drawings that should echo the surrounding text.
    heading: hex(theme?.markdown?.heading) ?? fg,
    link: hex(theme?.markdown?.link) ?? series[0]!,
    strong: hex(theme?.markdown?.strong) ?? fg,
    code: hex(theme?.markdown?.code) ?? fg,
    font,
  }
  for (let i = 0; i < SERIES_COUNT; i++) {
    const n = i + 1
    const color = series[i]!
    palette[`c${n}`] = color
    // A quiet version of the same hue on the card surface: area fills, bands, highlights behind labels.
    palette[`c${n}-soft`] = mix(color, surface, mode === "dark" ? 0.72 : 0.65)
  }
  return palette
}

/** Replaces `var(--name)` and `var(--name, fallback)` with palette values; unknown names keep their fallback. */
export function substituteTokens(svg: string, palette: Palette): string {
  return svg.replace(/var\(\s*--([a-zA-Z0-9-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/g, (match, name, fallback) => {
    const value = palette[name as string]
    if (value !== undefined) return value
    return fallback !== undefined ? String(fallback).trim() : match
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Fonts

/** Reads the configured terminal font family from Ghostty's config, if there is one. */
export function terminalFontFamily(): string | undefined {
  const config = path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), "ghostty", "config")
  try {
    for (const line of readFileSync(config, "utf8").split("\n")) {
      const match = /^\s*font-family\s*=\s*"?([^"#]+?)"?\s*$/.exec(line)
      if (match?.[1]) return match[1]
    }
  } catch {}
  return undefined
}

function fcMatch(pattern: string): { file: string; family: string } | undefined {
  try {
    const result = spawnSync("fc-match", ["-f", "%{file}\n%{family[0]}", pattern], { encoding: "utf8", timeout: 2000 })
    if (result.status !== 0) return undefined
    const [file, family] = result.stdout.split("\n")
    return file && family && existsSync(file) ? { file, family } : undefined
  } catch {
    return undefined
  }
}

/**
 * Line height over em size from the font's `hhea` table. Terminals size a cell from these metrics, so dividing the
 * cell height by this gives the pixel size of the chat's text.
 */
export function lineRatio(data: Uint8Array): number | undefined {
  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    let base = 0
    if (view.getUint32(0) === 0x74746366 /* ttcf */) base = view.getUint32(12)
    const tables = view.getUint16(base + 4)
    const find = (tag: string) => {
      for (let i = 0; i < tables; i++) {
        const record = base + 12 + i * 16
        const name = String.fromCharCode(...data.subarray(record, record + 4))
        if (name === tag) return view.getUint32(record + 8)
      }
      return undefined
    }
    const head = find("head")
    const hhea = find("hhea")
    if (head === undefined || hhea === undefined) return undefined
    const unitsPerEm = view.getUint16(head + 18)
    const ascender = view.getInt16(hhea + 4)
    const descender = view.getInt16(hhea + 6)
    const lineGap = view.getInt16(hhea + 8)
    const ratio = (ascender - descender + lineGap) / unitsPerEm
    return ratio > 0.8 && ratio < 3 ? ratio : undefined
  } catch {
    return undefined
  }
}

/** Finds font files for `family` (regular, bold, italic) with fontconfig, plus a generic fallback for coverage. */
export function resolveFonts(family: string | undefined, extraFiles: readonly string[] = []): FontSet {
  const wanted = family ?? terminalFontFamily() ?? "monospace"
  const faces = [`${wanted}:style=Regular`, `${wanted}:weight=bold`, `${wanted}:slant=italic`, "sans-serif"]
  const files: string[] = []
  let resolvedFamily: string | undefined
  for (const face of faces) {
    const match = fcMatch(face)
    if (!match) continue
    resolvedFamily ??= match.family
    if (!files.includes(match.file)) files.push(match.file)
  }
  for (const file of extraFiles) if (existsSync(file) && !files.includes(file)) files.push(file)
  let ratio: number | undefined
  if (files[0]) {
    try {
      ratio = lineRatio(new Uint8Array(readFileSync(files[0])))
    } catch {}
  }
  return { family: resolvedFamily ?? wanted, files, lineRatio: ratio ?? 1.2 }
}

// ---------------------------------------------------------------------------------------------------------------
// Rasterising

let ready: Promise<void> | undefined
function initResvg(): Promise<void> {
  ready ??= (async () => {
    const wasm = Bun.fileURLToPath(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"))
    await initWasm(await Bun.file(wasm).arrayBuffer())
  })()
  return ready
}

const fontBuffers = new Map<string, Uint8Array>()
function loadFonts(files: readonly string[]): Uint8Array[] {
  return files.flatMap((file) => {
    let data = fontBuffers.get(file)
    if (!data) {
      try {
        data = new Uint8Array(readFileSync(file))
      } catch {
        return []
      }
      fontBuffers.set(file, data)
    }
    return [data]
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Card

/** Padding between the card edge and the drawing, in SVG units (scaled like everything else). */
export const CARD_PADDING = 18
export const CARD_RADIUS = 10

const ROOT_TAG = /<svg\b[^>]*>/

/** Drawings sit on a card unless their root `<svg>` says `data-card="none"`. */
export function wantsCard(svg: string): boolean {
  const root = ROOT_TAG.exec(svg)?.[0] ?? ""
  return !/\bdata-card\s*=\s*["']none["']/.test(root)
}

/**
 * Nests the drawing in a padded, rounded card on the theme's raised surface, so every graphic has the same frame
 * without the author drawing one. The drawing keeps its own coordinate system.
 */
export function wrapInCard(
  svg: string,
  size: { width: number; height: number },
  palette: Palette,
): { svg: string; size: { width: number; height: number } } {
  const body = svg.replace(/<\?xml[^>]*\?>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "")
  const match = ROOT_TAG.exec(body)
  if (!match) return { svg, size }
  let root = match[0]
  const hasViewBox = /\bviewBox\s*=/.test(root)
  // Without a viewBox, width/height define the user space; keep it when we resize the element.
  if (!hasViewBox) root = root.replace(/<svg\b/, `<svg viewBox="0 0 ${size.width} ${size.height}"`)
  root = root.replace(/\s(?:x|y|width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, "")
  root = root.replace(/<svg\b/, `<svg x="${CARD_PADDING}" y="${CARD_PADDING}" width="${size.width}" height="${size.height}"`)
  const inner = body.slice(0, match.index) + root + body.slice(match.index + match[0].length)
  const width = size.width + CARD_PADDING * 2
  const height = size.height + CARD_PADDING * 2
  const card =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${CARD_RADIUS}"` +
    ` fill="${palette.surface}" stroke="${palette.grid}" stroke-width="1"/>` +
    inner.trim() +
    `</svg>`
  return { svg: card, size: { width, height } }
}

/** How many device pixels one SVG unit becomes, so `BASE_FONT_SIZE` text matches the chat text. */
export function naturalZoom(cellHeight: number, font: FontSet, textScale = 1): number {
  return ((cellHeight / font.lineRatio) * textScale) / BASE_FONT_SIZE
}

export interface Rasterised {
  readonly png: Uint8Array
  /** Pixel size of the PNG. */
  readonly width: number
  readonly height: number
  /** Cells the PNG covers at the snapshot's cell size. */
  readonly columns: number
  readonly rows: number
}

/**
 * Renders SVG source to a transparent PNG sized for the transcript: at natural zoom when it fits, shrunk to the
 * available columns when it does not. Throws on SVG that resvg cannot parse.
 */
export async function rasterise(
  source: string,
  snapshot: Snapshot,
  options: {
    readonly textScale?: number
    readonly maxRows?: number
    /** Paint this behind the drawing instead of leaving it transparent (the preview uses the chat background). */
    readonly background?: string
  } = {},
): Promise<Rasterised> {
  await initResvg()
  let svg = substituteTokens(source, snapshot.palette)
  const fontOptions = {
    fontBuffers: loadFonts(snapshot.font.files),
    defaultFontFamily: snapshot.font.family,
    defaultFontSize: BASE_FONT_SIZE,
    sansSerifFamily: snapshot.font.family,
    serifFamily: snapshot.font.family,
    monospaceFamily: snapshot.font.family,
    cursiveFamily: snapshot.font.family,
    fantasyFamily: snapshot.font.family,
  }
  const probe = new Resvg(svg, { font: fontOptions })
  const inner = { width: probe.width, height: probe.height }
  probe.free()
  if (!(inner.width > 0 && inner.height > 0)) throw new Error("SVG has no size: set width/height or viewBox")
  const carded = wantsCard(svg) ? wrapInCard(svg, inner, snapshot.palette) : undefined
  const intrinsic = carded?.size ?? inner
  if (carded) svg = carded.svg

  const { cell } = snapshot
  let zoom = naturalZoom(cell.height, snapshot.font, options.textScale)
  const maxWidth = Math.max(1, snapshot.columns) * cell.width
  if (intrinsic.width * zoom > maxWidth) zoom = maxWidth / intrinsic.width
  if (options.maxRows) {
    const maxHeight = options.maxRows * cell.height
    if (intrinsic.height * zoom > maxHeight) zoom = maxHeight / intrinsic.height
  }

  const resvg = new Resvg(svg, {
    font: fontOptions,
    fitTo: { mode: "zoom", value: zoom },
    shapeRendering: 2,
    textRendering: 1,
    ...(options.background ? { background: options.background } : {}),
  })
  try {
    const image = resvg.render()
    const png = image.asPng()
    const width = image.width
    const height = image.height
    image.free()
    return {
      png,
      width,
      height,
      columns: Math.max(1, Math.ceil(width / cell.width)),
      rows: Math.max(1, Math.ceil(height / cell.height)),
    }
  } finally {
    resvg.free()
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Snapshot file, for the preview script

export function snapshotPath(): string {
  const cache = process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache")
  return path.join(cache, "opencode-show-image", "snapshot.json")
}

let lastWritten: string | undefined
export function saveSnapshot(snapshot: Snapshot): void {
  const text = JSON.stringify(snapshot, null, 2)
  if (text === lastWritten) return
  try {
    const file = snapshotPath()
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
    lastWritten = text
  } catch {}
}

export function loadSnapshot(): Snapshot | undefined {
  try {
    return JSON.parse(readFileSync(snapshotPath(), "utf8")) as Snapshot
  } catch {
    return undefined
  }
}
