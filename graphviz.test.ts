import { describe, expect, test } from "bun:test"
import { dotArguments, dotToSvg, normaliseDotSvg } from "./graphviz"
import { paletteFromTheme } from "./svg"

const palette = paletteFromTheme(undefined, "dark", "Iosevka")
const hasDot = Bun.which("dot") !== null

describe("dotArguments", () => {
  test("themes graph, node and edge defaults with the palette and font", () => {
    const args = dotArguments(palette, "Iosevka")
    expect(args).toContain("-Gbgcolor=transparent")
    expect(args).toContain(`-Nfontcolor=${palette.fg}`)
    expect(args).toContain(`-Nfillcolor=${palette.panel}`)
    expect(args).toContain(`-Ecolor=${palette.muted}`)
    expect(args).toContain("-Efontname=Iosevka")
  })
})

describe("normaliseDotSvg", () => {
  test("drops the prolog and comments, and turns root point sizes into user units", () => {
    const svg = normaliseDotSvg(
      '<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "x" "y">\n<!-- made by dot -->\n' +
        '<svg width="62pt" height="206.5pt" viewBox="0 0 62 206.5"><text font-size="14.00">a</text></svg>',
    )
    expect(svg).toBe('<svg width="62" height="206.5" viewBox="0 0 62 206.5"><text font-size="14.00">a</text></svg>')
  })
})

describe.skipIf(!hasDot)("dotToSvg", () => {
  test("lays a graph out with theme defaults the graph can override", async () => {
    const svg = await dotToSvg('digraph { a -> b; b [color="var(--c2)"] }', palette, "monospace")
    expect(svg.startsWith("<svg")).toBe(true)
    expect(svg).toMatch(/<svg[^>]*width="[\d.]+"/)
    expect(svg).toContain(`stroke="${palette.muted}"`)
    expect(svg).toContain(`fill="${palette.panel}"`)
    expect(svg).toContain(`stroke="${palette.c2}"`)
  })

  test("reports Graphviz's syntax error", async () => {
    await expect(dotToSvg("digraph { a -> }", palette, "monospace")).rejects.toThrow(/syntax error/i)
  })
})

test("a missing dot command is reported plainly", async () => {
  await expect(dotToSvg("digraph { a }", palette, "monospace", { command: "dot-does-not-exist" })).rejects.toThrow(
    /Graphviz is not installed/,
  )
})
