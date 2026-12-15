#!/usr/bin/env bun
/**
 * Renders svg-render source to a PNG exactly as the OpenCode plugin would, so an agent can look at a drawing before
 * (or after) showing it. Uses the theme, font and cell size the plugin last saved; falls back to defaults.
 *
 *   bun preview.ts chart.svg                 # writes chart.png next to it
 *   bun preview.ts chart.svg -o /tmp/x.png
 *   cat chart.svg | bun preview.ts - -o /tmp/x.png
 *   bun preview.ts --palette                 # prints the var(--token) table and exits
 *
 * Options: --columns N (transcript width; default the saved one), --transparent (no chat background).
 */
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { loadSnapshot, paletteFromTheme, rasterise, resolveFonts, snapshotPath, type Snapshot } from "./svg"

function usage(message?: string): never {
  if (message) console.error(`preview: ${message}`)
  console.error("usage: bun preview.ts <file.svg|-> [-o out.png] [--columns N] [--transparent] | --palette")
  process.exit(2)
}

const args = process.argv.slice(2)
let input: string | undefined
let output: string | undefined
let columns: number | undefined
let transparent = false
let paletteOnly = false
for (let i = 0; i < args.length; i++) {
  const arg = args[i]!
  if (arg === "-o" || arg === "--output") output = args[++i] ?? usage("-o needs a path")
  else if (arg === "--columns") columns = Number(args[++i] ?? usage("--columns needs a number"))
  else if (arg === "--transparent") transparent = true
  else if (arg === "--palette") paletteOnly = true
  else if (arg === "-h" || arg === "--help") usage()
  else if (!input) input = arg
  else usage(`unexpected argument: ${arg}`)
}

const saved = loadSnapshot()
const snapshot: Snapshot = saved
  ? { ...saved, columns: columns ?? saved.columns }
  : (() => {
      const font = resolveFonts(undefined)
      return {
        palette: paletteFromTheme(undefined, "dark", font.family),
        mode: "dark" as const,
        font,
        cell: { width: 9, height: 18 },
        columns: columns ?? 100,
      }
    })()

if (paletteOnly) {
  console.log(`# ${saved ? `from ${snapshotPath()}` : "defaults (the plugin has not drawn anything yet)"}`)
  console.log(`# mode ${snapshot.mode}, font "${snapshot.font.family}", ${snapshot.columns} columns`)
  for (const [name, value] of Object.entries(snapshot.palette)) console.log(`--${name}: ${value}`)
  process.exit(0)
}

if (!input) usage("no input")
if (!Number.isFinite(snapshot.columns) || snapshot.columns < 1) usage("--columns must be a positive number")
const source = input === "-" ? readFileSync(0, "utf8") : readFileSync(input, "utf8")
output ??= input === "-" ? "preview.png" : path.join(path.dirname(input), `${path.parse(input).name}.png`)

try {
  const rendered = await rasterise(source, snapshot, {
    maxRows: 40,
    background: transparent ? undefined : snapshot.palette.bg,
  })
  writeFileSync(output, rendered.png)
  console.log(
    `${output}: ${rendered.width}x${rendered.height} px, ${rendered.columns}x${rendered.rows} cells` +
      ` of ${snapshot.columns} columns${saved ? "" : " (default theme; the plugin has not saved one yet)"}`,
  )
} catch (error) {
  console.error(`preview: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
