import { describe, expect, test } from "bun:test"
import { clampView, cropOf, initialView, maxZoom, panBy, zoomAt } from "./zoom"

const W = 1000
const H = 500

describe("zoom", () => {
  test("the initial view shows the whole image", () => {
    expect(cropOf(initialView(W, H), W, H)).toBeUndefined()
  })

  test("zooming at the centre crops around the centre", () => {
    const view = zoomAt(initialView(W, H), 2, 0.5, 0.5, W, H)
    expect(view.zoom).toBe(2)
    expect(cropOf(view, W, H)).toEqual({ left: 250, top: 125, width: 500, height: 250 })
  })

  test("zooming at a point keeps that point under the pointer", () => {
    // The point at 3/4 across and 1/4 down stays at 3/4 across and 1/4 down of the crop.
    const view = zoomAt(initialView(W, H), 2, 0.75, 0.25, W, H)
    const crop = cropOf(view, W, H)!
    // Within the one pixel the crop rounds to.
    expect(Math.abs(crop.left + 0.75 * crop.width - 750)).toBeLessThanOrEqual(1)
    expect(Math.abs(crop.top + 0.25 * crop.height - 125)).toBeLessThanOrEqual(1)
  })

  test("zooming at a corner stays inside the image", () => {
    const crop = cropOf(zoomAt(initialView(W, H), 4, 0, 0, W, H), W, H)!
    expect(crop).toEqual({ left: 0, top: 0, width: 250, height: 125 })
  })

  test("zoom never goes below 1 or above the limit", () => {
    expect(zoomAt(initialView(W, H), 0.25, 0.5, 0.5, W, H).zoom).toBe(1)
    expect(zoomAt(initialView(W, H), 1e6, 0.5, 0.5, W, H).zoom).toBe(maxZoom(W, H))
    expect(maxZoom(4, 4)).toBe(1)
  })

  test("panning moves by fractions of the shown area and stops at the edges", () => {
    const zoomed = zoomAt(initialView(W, H), 2, 0.5, 0.5, W, H)
    expect(cropOf(panBy(zoomed, 0.25, 0, W, H), W, H)!.left).toBe(375)
    expect(cropOf(panBy(zoomed, 10, 10, W, H), W, H)).toEqual({ left: 500, top: 250, width: 500, height: 250 })
    expect(cropOf(panBy(zoomed, -10, -10, W, H), W, H)).toEqual({ left: 0, top: 0, width: 500, height: 250 })
  })

  test("panning the whole image does nothing", () => {
    expect(panBy(initialView(W, H), 1, 1, W, H)).toEqual(clampView(initialView(W, H), W, H))
  })
})
