/**
 * ```dot / ```graphviz blocks: Graphviz lays the graph out as SVG, themed through default attributes, and the
 * result goes through the same pipeline as ```svg-render (card, terminal font, chat-sized text).
 */
import { substituteTokens, type Palette } from "./svg"

/** How long `dot` may run before the block gives up. */
const DOT_TIMEOUT_MS = 10_000

/**
 * Default graph, node and edge attributes in the theme's colours and the terminal font. They are only defaults, so
 * anything the graph sets itself wins.
 */
export function dotArguments(palette: Palette, fontFamily: string): string[] {
  const fg = palette.fg!
  const muted = palette.muted!
  const defaults: Record<"G" | "N" | "E", Record<string, string>> = {
    G: { bgcolor: "transparent", color: palette.border!, fontcolor: fg, fontname: fontFamily, pad: "0" },
    N: {
      color: palette.border!,
      fillcolor: palette.panel!,
      fontcolor: fg,
      fontname: fontFamily,
      style: "filled",
    },
    E: { color: muted, fontcolor: muted, fontname: fontFamily, arrowsize: "0.8" },
  }
  return Object.entries(defaults).flatMap(([kind, attributes]) =>
    Object.entries(attributes).map(([name, value]) => `-${kind}${name}=${value}`),
  )
}

/**
 * Makes `dot -Tsvg` output fit the SVG pipeline: drops the XML prolog and comments, and turns the root's point sizes
 * into plain user units, so that `fontsize=14` (Graphviz's default) lands at the chat text size like `font-size: 14`
 * does in ```svg-render.
 */
export function normaliseDotSvg(svg: string): string {
  const body = svg
    .replace(/<\?xml[^>]*\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim()
  return body.replace(/<svg\b[^>]*>/, (root) =>
    root.replace(/\b(width|height)="([\d.]+)pt"/g, (_match, name: string, value: string) => `${name}="${value}"`),
  )
}

/**
 * Lays a DOT graph out as themed SVG. `var(--token)` in quoted attribute values takes theme colours, as in
 * ```svg-render. Throws with Graphviz's message when the graph does not parse, or when `dot` is missing.
 */
export async function dotToSvg(
  source: string,
  palette: Palette,
  fontFamily: string,
  options: { readonly command?: string; readonly timeoutMs?: number } = {},
): Promise<string> {
  const command = options.command ?? "dot"
  let child: ReturnType<typeof Bun.spawn>
  try {
    child = Bun.spawn([command, "-Tsvg", ...dotArguments(palette, fontFamily)], {
      stdin: new TextEncoder().encode(substituteTokens(source, palette)),
      stdout: "pipe",
      stderr: "pipe",
    })
  } catch {
    throw new Error(`Graphviz is not installed (no \`${command}\` on PATH)`)
  }
  const timer = setTimeout(() => child.kill(), options.timeoutMs ?? DOT_TIMEOUT_MS)
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout as ReadableStream).text(),
      new Response(child.stderr as ReadableStream).text(),
      child.exited,
    ])
    if (child.signalCode) throw new Error("dot took too long")
    if (code !== 0 || !stdout.includes("<svg")) {
      const message = stderr
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith("Warning"))
      throw new Error(message ?? `dot exited with status ${code}`)
    }
    return normaliseDotSvg(stdout)
  } finally {
    clearTimeout(timer)
  }
}
