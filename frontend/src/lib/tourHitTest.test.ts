// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { pin, shape } from '../test/annotations'
import { hitTestAnnotations } from './tourHitTest'

// Screen = image (zoom 1, no rotation) unless a test says otherwise.
const identity = (p: { x: number; y: number }) => ({ x: p.x, y: p.y })

describe('hitTestAnnotations', () => {
  it('finds a pin marker by its head, above the point it stands on', () => {
    const pins = [pin('p1', 10, { x: 100, y: 100 })]
    expect(hitTestAnnotations(pins, [], { x: 100, y: 80 }, identity)).toBe('pin:p1')
    expect(hitTestAnnotations(pins, [], { x: 100, y: 99 }, identity)).toBe('pin:p1')
    expect(hitTestAnnotations(pins, [], { x: 100, y: 125 }, identity)).toBeNull()
    expect(hitTestAnnotations(pins, [], { x: 130, y: 80 }, identity)).toBeNull()
  })

  it('finds an arrow along its body at its angle', () => {
    // 90°: the tail is 30 px to the right of the tip.
    const pins = [pin('a', 10, { x: 0, y: 0, shape: 'arrow', rotation_deg: 90 })]
    expect(hitTestAnnotations(pins, [], { x: 25, y: 2 }, identity)).toBe('pin:a')
    expect(hitTestAnnotations(pins, [], { x: 0, y: -25 }, identity)).toBeNull()
  })

  it('finds a dot pin around its centre', () => {
    const pins = [pin('d', 10, { x: 50, y: 50, shape: 'circle' })]
    expect(hitTestAnnotations(pins, [], { x: 58, y: 50 }, identity)).toBe('pin:d')
    expect(hitTestAnnotations(pins, [], { x: 70, y: 50 }, identity)).toBeNull()
  })

  it('finds a stroke near its line, and never inside an open stroke', () => {
    const shapes = [shape('f', 0, {
      kind: 'freehand', x: 0, y: 0, w: 100, h: 100,
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }],
    })]
    expect(hitTestAnnotations([], shapes, { x: 50, y: 4 }, identity)).toBe('shape:f')
    expect(hitTestAnnotations([], shapes, { x: 60, y: 30 }, identity)).toBeNull()
    // Filled, it encloses an area.
    shapes[0].fill_enabled = true
    expect(hitTestAnnotations([], shapes, { x: 80, y: 30 }, identity)).toBe('shape:f')
  })

  it('follows a smoothed stroke where it is drawn, not its stored corners', () => {
    // Smoothing rounds the V's tip to about (100, 90), some 8 px off the
    // stored polyline: a click on the drawn tip finds the stroke.
    const v = [shape('v', 0, {
      kind: 'freehand', x: 0, y: 0, w: 200, h: 100,
      points: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }],
    })]
    expect(hitTestAnnotations([], v, { x: 100, y: 89 }, identity)).toBe('shape:v')
    // Drawn straight, the stroke runs through its points.
    v[0].smoothing = false
    expect(hitTestAnnotations([], v, { x: 100, y: 89 }, identity)).toBeNull()
    expect(hitTestAnnotations([], v, { x: 100, y: 98 }, identity)).toBe('shape:v')
  })

  it('finds lines and brackets by their segments', () => {
    const shapes = [
      shape('l', 0, { kind: 'line', points: [{ x: 0, y: 0 }, { x: 0, y: 100 }] }),
      shape('b', 1, { kind: 'bracket', points: [{ x: 240, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 240, y: 100 }] }),
    ]
    expect(hitTestAnnotations([], shapes, { x: 3, y: 50 }, identity)).toBe('shape:l')
    expect(hitTestAnnotations([], shapes, { x: 230, y: 98 }, identity)).toBe('shape:b')
    expect(hitTestAnnotations([], shapes, { x: 220, y: 50 }, identity)).toBeNull()
  })

  it('prefers an outline or pin to the inside of a shape, then the smallest inside', () => {
    const shapes = [
      shape('big', 2, { x: 0, y: 0, w: 400, h: 400 }),
      shape('small', 1, { x: 100, y: 100, w: 50, h: 50 }),
      shape('ring', 0, { kind: 'circle', x: 300, y: 300, w: 80, h: 80 }),
    ]
    // Inside both rectangles: the smaller, though it is lower in the stack.
    expect(hitTestAnnotations([], shapes, { x: 120, y: 120 }, identity)).toBe('shape:small')
    // On the circle's outline, inside the big rectangle: the outline.
    expect(hitTestAnnotations([], shapes, { x: 380, y: 340 }, identity)).toBe('shape:ring')
    // A pin inside the big rectangle.
    const pins = [pin('p', 0, { x: 250, y: 250 })]
    expect(hitTestAnnotations(pins, shapes, { x: 250, y: 232 }, identity)).toBe('pin:p')
  })

  it('takes the topmost of two annotations under the click', () => {
    const pins = [pin('low', 1, { x: 100, y: 100 }), pin('high', 2, { x: 104, y: 100 })]
    expect(hitTestAnnotations(pins, [], { x: 102, y: 80 }, identity)).toBe('pin:high')
    // Inside two shapes the same size, away from their outlines: the upper.
    const shapes = [shape('under', 0, { x: 0, y: 0, w: 100, h: 100 }), shape('over', 1, { x: 0, y: 0, w: 100, h: 100 })]
    expect(hitTestAnnotations([], shapes, { x: 50, y: 50 }, identity)).toBe('shape:over')
  })

  it('finds a circle by its inside', () => {
    const shapes = [shape('c', 0, { kind: 'circle', x: 0, y: 0, w: 100, h: 100 })]
    expect(hitTestAnnotations([], shapes, { x: 50, y: 50 }, identity)).toBe('shape:c')
    expect(hitTestAnnotations([], shapes, { x: 3, y: 3 }, identity)).toBeNull()
  })

  it('finds a filled three-point stroke by its inside', () => {
    const shapes = [shape('f', 0, {
      kind: 'freehand', fill_enabled: true, smoothing: false,
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }],
    })]
    expect(hitTestAnnotations([], shapes, { x: 80, y: 30 }, identity)).toBe('shape:f')
  })

  it('measures in screen pixels, through zoom and rotation', () => {
    // Zoomed out 10×: a 6 px tolerance is 60 image px.
    const zoomedOut = (p: { x: number; y: number }) => ({ x: p.x / 10, y: p.y / 10 })
    const line = [shape('l', 0, { kind: 'line', points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }] })]
    expect(hitTestAnnotations([], line, { x: 50, y: 5 }, zoomedOut)).toBe('shape:l')
    expect(hitTestAnnotations([], line, { x: 50, y: 5 }, identity)).toBe('shape:l')
    expect(hitTestAnnotations([], line, { x: 50, y: 8 }, zoomedOut)).toBeNull()
    // Rotated 90°: the image's x axis runs down the screen.
    const rotated = (p: { x: number; y: number }) => ({ x: -p.y, y: p.x })
    expect(hitTestAnnotations([], line, { x: 0, y: 500 }, rotated)).toBe('shape:l')
    expect(hitTestAnnotations([], line, { x: 500, y: 0 }, rotated)).toBeNull()
    // A marker stays upright on screen whatever the rotation.
    const pins = [pin('p', 0, { x: 100, y: 0 })]
    expect(hitTestAnnotations(pins, [], { x: 0, y: 80 }, rotated)).toBe('pin:p')
  })
})
