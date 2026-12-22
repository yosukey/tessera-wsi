// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { pin, shape } from '../test/annotations'
import { freehandBounds } from './tourShapes'
import { moveAnnotations, movedOnly } from './tourMove'
import { bracketPoints, flipBracket } from './tourBracket'

describe('moveAnnotations', () => {
  it('moves the named pins and shapes and leaves the others as they are', () => {
    const pins = [pin('a', 5, { x: 10, y: 20 }), pin('b', 6, { x: 1, y: 2 })]
    const shapes = [shape('a', 0, { x: 100, y: 200, w: 30, h: 40 }), shape('b', 1)]
    const out = moveAnnotations(pins, shapes, new Set(['pin:a', 'shape:b']), 3, -4)
    expect(out.pins[0]).toEqual({ ...pins[0], x: 13, y: 16 })
    expect(out.shapes_l0[1]).toEqual({ ...shapes[1], x: 3, y: -4 })
    // A pin and a shape may share an id: only the kind named moves.
    expect(out.pins[1]).toBe(pins[1])
    expect(out.shapes_l0[0]).toBe(shapes[0])
  })

  it.each(['freehand', 'line', 'bracket'] as const)('takes the vertices of a %s along with its box', (kind) => {
    const all = [{ x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 50 }, { x: 10, y: 50 }]
    const points = kind === 'line' ? all.slice(0, 2) : all
    const before = shape('s', 0, { kind, points, ...freehandBounds(points), label: 'L', group_id: 'g' })
    const [after] = moveAnnotations([], [before], new Set(['shape:s']), 7, 9).shapes_l0
    expect(after.points).toEqual(points.map((p) => ({ x: p.x + 7, y: p.y + 9 })))
    expect(after).toEqual({ ...before, ...freehandBounds(after.points), points: after.points })
    expect([after.w, after.h]).toEqual([before.w, before.h])
    // The vertices it was given are not written to.
    expect(before.points[0]).toEqual({ x: 10, y: 10 })
  })

  it('returns what it was given for no movement', () => {
    const pins = [pin('a')]
    const shapes = [shape('b')]
    const out = moveAnnotations(pins, shapes, new Set(['pin:a', 'shape:b']), 0, 0)
    expect(out.pins).toBe(pins)
    expect(out.shapes_l0).toBe(shapes)
  })
})

describe('movedOnly', () => {
  const points = bracketPoints({ x: 0.1, y: 0.7 }, { x: 0.1, y: 90.3 })
  const from = {
    pins: [pin('a', 5, { x: 10, y: 20 }), pin('b', 6)],
    shapes_l0: [shape('r', 0, { x: 1, y: 2 }), shape('k', 1, { kind: 'bracket', points, ...freehandBounds(points) })],
  }
  const move = (keys: string[], dx = 1234.567, dy = -0.123) => moveAnnotations(from.pins, from.shapes_l0, new Set(keys), dx, dy)

  it('names what a move moved', () => {
    expect(movedOnly(from, move(['pin:a', 'shape:k']))).toEqual(['pin:a', 'shape:k'])
    expect(movedOnly(from, move(['shape:r']))).toEqual(['shape:r'])
  })

  it('is null when nothing moved', () => {
    expect(movedOnly(from, { ...from })).toBeNull()
    expect(movedOnly(from, { pins: [...from.pins], shapes_l0: [...from.shapes_l0] })).toBeNull()
  })

  it('is null when anything else changed, with a move or without', () => {
    const moved = move(['pin:a', 'shape:r', 'shape:k'])
    const other = (over: Partial<typeof from>) => movedOnly(from, { ...moved, ...over })
    const [r, k] = moved.shapes_l0
    expect(other({ pins: [{ ...moved.pins[0], label: 'x' }, moved.pins[1]] })).toBeNull()
    expect(other({ pins: moved.pins.slice(0, 1) })).toBeNull()
    expect(other({ pins: [moved.pins[1], moved.pins[0]] })).toBeNull()
    expect(other({ shapes_l0: [{ ...r, w: 11 }, k] })).toBeNull()
    // Flipped: a box of the same size elsewhere, but other vertices in it.
    const flipped = flipBracket(points)
    const bounds = freehandBounds(flipped)
    expect(bounds.w).toBeCloseTo(from.shapes_l0[1].w)
    expect(movedOnly(from, { ...from, shapes_l0: [from.shapes_l0[0], { ...from.shapes_l0[1], points: flipped, ...bounds, w: from.shapes_l0[1].w }] })).toBeNull()
    // A box moved off its vertices.
    expect(movedOnly(from, { ...from, shapes_l0: [from.shapes_l0[0], { ...from.shapes_l0[1], x: 50 }] })).toBeNull()
  })
})
