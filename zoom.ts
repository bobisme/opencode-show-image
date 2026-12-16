/**
 * Zoom and pan for the image viewer, as pure functions over a view: a zoom factor (1 shows the whole image) and the
 * point of the image, in source pixels, at the centre of the screen.
 */

export interface View {
  readonly zoom: number
  readonly cx: number
  readonly cy: number
}

export interface Crop {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Each zoom step multiplies or divides by this. */
export const ZOOM_STEP = 1.5
/** Zooming stops when the visible part would be narrower or shorter than this many source pixels. */
const MIN_VISIBLE = 8

export function initialView(width: number, height: number): View {
  return { zoom: 1, cx: width / 2, cy: height / 2 }
}

/** Largest useful zoom for an image: until MIN_VISIBLE pixels fill the screen, and never below 1. */
export function maxZoom(width: number, height: number): number {
  return Math.max(1, Math.min(width, height) / MIN_VISIBLE)
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/** The view with its zoom limited and its centre moved so the visible part stays inside the image. */
export function clampView(view: View, width: number, height: number): View {
  const zoom = clamp(view.zoom, 1, maxZoom(width, height))
  const halfW = width / zoom / 2
  const halfH = height / zoom / 2
  return { zoom, cx: clamp(view.cx, halfW, width - halfW), cy: clamp(view.cy, halfH, height - halfH) }
}

/** The part of the image the view shows, in whole source pixels, or undefined for the whole image. */
export function cropOf(view: View, width: number, height: number): Crop | undefined {
  const v = clampView(view, width, height)
  if (v.zoom <= 1) return undefined
  const cropW = clamp(Math.round(width / v.zoom), 1, width)
  const cropH = clamp(Math.round(height / v.zoom), 1, height)
  return {
    left: clamp(Math.round(v.cx - cropW / 2), 0, width - cropW),
    top: clamp(Math.round(v.cy - cropH / 2), 0, height - cropH),
    width: cropW,
    height: cropH,
  }
}

/**
 * Zooms by `factor`, keeping the image point under (`fx`, `fy`) fixed on screen. `fx` and `fy` are fractions of the
 * shown area, 0.5 being its centre.
 */
export function zoomAt(view: View, factor: number, fx: number, fy: number, width: number, height: number): View {
  const before = clampView(view, width, height)
  const zoom = clamp(before.zoom * factor, 1, maxZoom(width, height))
  // The image point under the pointer, then the centre that puts it back under the pointer at the new zoom.
  const px = before.cx + (fx - 0.5) * (width / before.zoom)
  const py = before.cy + (fy - 0.5) * (height / before.zoom)
  return clampView(
    { zoom, cx: px - (fx - 0.5) * (width / zoom), cy: py - (fy - 0.5) * (height / zoom) },
    width,
    height,
  )
}

/** Pans by fractions of the shown area: `dx` 1 moves right by one screenful. */
export function panBy(view: View, dx: number, dy: number, width: number, height: number): View {
  const v = clampView(view, width, height)
  return clampView(
    { zoom: v.zoom, cx: v.cx + (dx * width) / v.zoom, cy: v.cy + (dy * height) / v.zoom },
    width,
    height,
  )
}
