import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  BASE_FONT_SIZE,
  CARD_PADDING,
  hex,
  lineRatio,
  mix,
  naturalZoom,
  paletteFromTheme,
  rasterise,
  resolveFonts,
  substituteTokens,
  wantsCard,
  wrapInCard,
  type Snapshot,
} from "./svg"

const rgba = (r: number, g: number, b: number, a = 1) => ({ r: r / 255, g: g / 255, b: b / 255, a })

describe("hex", () => {
  test("opaque and translucent colours", () => {
    expect(hex(rgba(255, 0, 128))).toBe("#ff0080")
    expect(hex(rgba(0, 0, 0, 0.5))).toBe("#00000080")
    expect(hex(undefined)).toBeUndefined()
  })
})

describe("paletteFromTheme", () => {
  const scale = (n: number) =>
    Object.fromEntries([100, 200, 300, 400, 500, 600, 700, 800, 900].map((step) => [step, rgba(n, step / 4, 0)]))
  const theme = {
    text: { base: rgba(250, 250, 250), muted: rgba(150, 150, 150), feedback: { error: { base: rgba(255, 0, 0) } } },
    background: { base: rgba(10, 10, 10) },
    categorical: [scale(1), scale(2), scale(3), scale(4)],
  }

  test("reads text, background and feedback colours", () => {
    const palette = paletteFromTheme(theme, "dark", "Mono")
    expect(palette.fg).toBe("#fafafa")
    expect(palette.muted).toBe("#969696")
    expect(palette.bg).toBe("#0a0a0a")
    expect(palette.error).toBe("#ff0000")
    expect(palette.font).toBe("Mono")
  })

  test("series read step 400 of each categorical hue in both modes", () => {
    expect(paletteFromTheme(theme, "dark", "x").c1).toBe(hex(rgba(1, 100, 0)))
    expect(paletteFromTheme(theme, "light", "x").c1).toBe(hex(rgba(1, 100, 0)))
    expect(paletteFromTheme(theme, "dark", "x").c4).toBe(hex(rgba(4, 100, 0)))
  })

  test("the real opencode dark theme gives its own blue/purple/green/orange/red, then syntax colours", () => {
    const hue = (h400: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(h400.slice(i, i + 2), 16))
      return { 400: rgba(r!, g!, b!) } as Record<number, ReturnType<typeof rgba>>
    }
    const opencode = {
      text: { base: rgba(255, 255, 255), muted: rgba(128, 128, 128), faint: rgba(128, 128, 128) },
      background: { base: rgba(8, 8, 8), raised: { base: rgba(20, 20, 20) } },
      border: { base: rgba(72, 72, 72) },
      categorical: ["#7699fe", "#a383e2", "#9ee77a", "#ecb081", "#ef6c6c"].map(hue),
      hue: { accent: hue("#7699fe") },
      syntax: { operator: rgba(0x56, 0xb6, 0xc2), type: rgba(0xe5, 0xc0, 0x7b), variable: rgba(0xe0, 0x6c, 0x75) },
      markdown: { heading: rgba(0x9d, 0x7c, 0xd8), link: rgba(0xfa, 0xb2, 0x83) },
    }
    const palette = paletteFromTheme(opencode, "dark", "x")
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => palette[`c${n}`])).toEqual([
      "#7699fe",
      "#a383e2",
      "#9ee77a",
      "#ecb081",
      "#ef6c6c",
      "#56b6c2",
      "#e5c07b",
      "#e06c75",
    ])
    expect(palette.accent).toBe("#7699fe")
    expect(palette.heading).toBe("#9d7cd8")
    expect(palette.link).toBe("#fab283")
    // faint is aliased to muted in this theme, so it is pulled toward the background.
    expect(palette.faint).not.toBe(palette.muted)
    // soft fills sit between the hue and the card surface.
    expect(palette["c1-soft"]).toBe(mix("#7699fe", "#141414", 0.72))
    expect(palette.grid).toBe(mix("#484848", "#141414", 0.5))
  })

  test("a missing theme still gives every token", () => {
    const palette = paletteFromTheme(undefined, "dark", "x")
    for (const name of ["fg", "muted", "faint", "bg", "surface", "border", "accent", "success", "warning", "error", "info"])
      expect(palette[name]).toMatch(/^#/)
    for (let i = 1; i <= 8; i++) expect(palette[`c${i}`]).toMatch(/^#/)
  })
})

describe("substituteTokens", () => {
  const palette = { fg: "#fff", c1: "#123456" }
  test("replaces known tokens, keeps fallbacks for unknown ones, leaves the rest", () => {
    expect(substituteTokens('<rect fill="var(--c1)" stroke="var( --fg )"/>', palette)).toBe(
      '<rect fill="#123456" stroke="#fff"/>',
    )
    expect(substituteTokens('fill="var(--nope, rgba(1, 2, 3, 0.5))"', palette)).toBe('fill="rgba(1, 2, 3, 0.5)"')
    expect(substituteTokens('fill="var(--nope)"', palette)).toBe('fill="var(--nope)"')
    expect(substituteTokens("style='color: var(--fg); fill: var(--c1, red)'", palette)).toBe(
      "style='color: #fff; fill: #123456'",
    )
  })
})

describe("card", () => {
  const palette = { surface: "#141414", grid: "#2e2e2e" }
  test("is on unless the root opts out", () => {
    expect(wantsCard('<svg viewBox="0 0 10 10">')).toBe(true)
    expect(wantsCard('<svg data-card="none" viewBox="0 0 10 10">')).toBe(false)
    expect(wantsCard("<svg viewBox='0 0 10 10' data-card='none'>")).toBe(false)
    // Only the root element counts.
    expect(wantsCard('<svg viewBox="0 0 10 10"><g data-card="none"/></svg>')).toBe(true)
  })
  test("nests the drawing, padded, keeping its coordinate system", () => {
    const { svg, size } = wrapInCard(
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="200" height="50" x="9"><rect/></svg>',
      { width: 200, height: 50 },
      palette,
    )
    expect(size).toEqual({ width: 200 + 2 * CARD_PADDING, height: 50 + 2 * CARD_PADDING })
    expect(svg).not.toContain("<?xml")
    expect(svg).toContain('fill="#141414" stroke="#2e2e2e"')
    // The inner root gets a viewBox for its old size, and its own position/size are replaced.
    expect(svg).toContain(
      `<svg x="${CARD_PADDING}" y="${CARD_PADDING}" width="200" height="50" viewBox="0 0 200 50" xmlns="http://www.w3.org/2000/svg">`,
    )
    expect(svg.match(/\sx="9"/)).toBeNull()
  })
})

describe("fonts", () => {
  const fonts = resolveFonts(undefined)
  test("finds at least one font file through fontconfig", () => {
    expect(fonts.files.length).toBeGreaterThan(0)
    expect(fonts.family.length).toBeGreaterThan(0)
  })
  test("reads a plausible line ratio from the font", () => {
    const ratio = lineRatio(new Uint8Array(readFileSync(fonts.files[0]!)))
    expect(ratio).toBeGreaterThan(0.8)
    expect(ratio).toBeLessThan(3)
  })
  test("natural zoom makes base-size text the height of a line of chat text", () => {
    const zoom = naturalZoom(24, { family: "x", files: [], lineRatio: 1.2 })
    expect(BASE_FONT_SIZE * zoom).toBeCloseTo(20)
  })
})

describe("rasterise", () => {
  const font = resolveFonts(undefined)
  const snapshot = (columns: number): Snapshot => ({
    palette: paletteFromTheme(undefined, "dark", font.family),
    mode: "dark",
    font: { ...font, lineRatio: 1.25 },
    cell: { width: 10, height: 20 },
    columns,
  })
  // Sizing tests opt out of the card so the arithmetic is about the drawing alone.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100" data-card="none">
    <rect width="400" height="100" fill="var(--c1)"/><text x="10" y="60" fill="var(--fg)">hello</text></svg>`

  test("adds the card's padding on every side by default", async () => {
    const carded = svg.replace(' data-card="none"', "")
    const plain = await rasterise(svg, snapshot(100))
    const withCard = await rasterise(carded, snapshot(100))
    const zoom = (20 / 1.25) / 14
    expect(withCard.width).toBe(Math.round((400 + 2 * CARD_PADDING) * zoom))
    expect(withCard.height).toBe(Math.round((100 + 2 * CARD_PADDING) * zoom))
    expect(withCard.width).toBeGreaterThan(plain.width)
  })

  test("draws at natural size when it fits", async () => {
    // zoom = (20 / 1.25) / 14 = 1.142857 -> 457 x 114 px -> 46 x 6 cells
    const out = await rasterise(svg, snapshot(100))
    expect(out.width).toBe(457)
    expect(out.height).toBe(114)
    expect(out.columns).toBe(46)
    expect(out.rows).toBe(6)
    expect(Array.from(out.png.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47])
  })

  test("shrinks to the available columns", async () => {
    const out = await rasterise(svg, snapshot(20))
    expect(out.width).toBe(200)
    expect(out.columns).toBe(20)
  })

  test("caps the height in rows", async () => {
    const tall = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="1000" data-card="none"><rect width="100" height="1000"/></svg>`
    const out = await rasterise(tall, snapshot(100), { maxRows: 10 })
    expect(out.height).toBe(200)
    expect(out.rows).toBe(10)
  })

  test("rejects malformed SVG", async () => {
    await expect(rasterise("<svg", snapshot(100))).rejects.toThrow()
  })
})
