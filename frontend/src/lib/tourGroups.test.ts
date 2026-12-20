import { describe, expect, it } from 'vitest'
import { pin, shape } from '../test/annotations'
import { orderAnnotations } from './tourLayers'
import {
  addToGroup,
  annotationBlocks,
  groupBounds,
  groupSummary,
  groupTogether,
  leaveGroup,
  moveBlock,
  normalizeGroups,
  recolorGroup,
  ungroup,
} from './tourGroups'

// Bottom → top, as "kind:id".
const stack = (a: { pins: any[]; shapes_l0: any[] }) =>
  orderAnnotations(a.pins, a.shapes_l0).map((e) => `${e.kind}:${e.item.id}`)

describe('normalizeGroups', () => {
  it('returns the inputs when the rules already hold', () => {
    const pins = [pin('p1')]
    const shapes = [shape('a', 0, { group_id: 'g' }), shape('b', 1, { group_id: 'g' })]
    const out = normalizeGroups(pins, shapes)
    expect(out.pins).toBe(pins)
    expect(out.shapes_l0).toBe(shapes)
  })

  it('dissolves a group of one', () => {
    const out = normalizeGroups([pin('p1', 1_000_000, { group_id: 'g' })], [shape('a')])
    expect(out.pins[0].group_id).toBe('')
  })

  it("gathers members at the topmost member's place", () => {
    const shapes = [
      shape('a', 0, { group_id: 'g' }),
      shape('x', 1),
      shape('b', 2, { group_id: 'g' }),
      shape('y', 3),
    ]
    const out = normalizeGroups([], shapes)
    expect(stack(out)).toEqual(['shape:x', 'shape:a', 'shape:b', 'shape:y'])
  })

  it('gathers a group of pins and shapes together', () => {
    const out = normalizeGroups([pin('p', 1_000_000, { group_id: 'g' })], [shape('a', 0, { group_id: 'g' }), shape('x', 5)])
    expect(stack(out)).toEqual(['shape:x', 'shape:a', 'pin:p'])
  })
})

describe('annotationBlocks', () => {
  it('makes one block per group and one per loose annotation', () => {
    const blocks = annotationBlocks([pin('p')], [shape('a', 0, { group_id: 'g' }), shape('b', 1, { group_id: 'g' }), shape('c', 2)])
    expect(blocks.map((b) => [b.groupId, b.entries.map((e) => e.item.id)])).toEqual([
      ['g', ['a', 'b']], [null, ['c']], [null, ['p']],
    ])
  })

  it('treats a lone member as loose', () => {
    expect(annotationBlocks([], [shape('a', 0, { group_id: 'g' })])[0].groupId).toBeNull()
  })
})

describe('moveBlock', () => {
  const shapes = [shape('a', 0, { group_id: 'g' }), shape('b', 1, { group_id: 'g' }), shape('c', 2), shape('d', 3)]

  it('moves a group as one', () => {
    const out = moveBlock([], shapes, (b) => b.groupId === 'g', 'forward')
    expect(stack(out)).toEqual(['shape:c', 'shape:a', 'shape:b', 'shape:d'])
    const front = moveBlock([], shapes, (b) => b.groupId === 'g', 'front')
    expect(stack(front)).toEqual(['shape:c', 'shape:d', 'shape:a', 'shape:b'])
  })

  it('moves a loose annotation past a whole group', () => {
    const out = moveBlock([], shapes, (b) => b.groupId === null && b.entries[0].item.id === 'c', 'backward')
    expect(stack(out)).toEqual(['shape:c', 'shape:a', 'shape:b', 'shape:d'])
  })

  it('moves a block forward from the middle by one', () => {
    const out = moveBlock([], shapes, (b) => b.groupId === null && b.entries[0].item.id === 'c', 'forward')
    expect(stack(out)).toEqual(['shape:a', 'shape:b', 'shape:d', 'shape:c'])
  })
})

describe('groupTogether', () => {
  it('groups two or more and gathers them', () => {
    const out = groupTogether([pin('p')], [shape('a', 0), shape('x', 1), shape('b', 2)], new Set(['p']), new Set(['a']), 'G')
    expect(out.groupId).toBe('G')
    expect(out.pins[0].group_id).toBe('G')
    expect(out.shapes_l0.find((s) => s.id === 'a')!.group_id).toBe('G')
    expect(stack(out)).toEqual(['shape:x', 'shape:b', 'shape:a', 'pin:p'])
  })

  it('merges the groups it is given instead of nesting them', () => {
    const shapes = [shape('a', 0, { group_id: 'g1' }), shape('b', 1, { group_id: 'g1' }), shape('c', 2)]
    const out = groupTogether([], shapes, new Set(), new Set(['a', 'b', 'c']), 'G')
    expect(out.shapes_l0.map((s) => s.group_id)).toEqual(['G', 'G', 'G'])
  })

  it('leaves a single annotation alone', () => {
    const shapes = [shape('a')]
    const out = groupTogether([], shapes, new Set(), new Set(['a']))
    expect(out.groupId).toBeNull()
    expect(out.shapes_l0).toBe(shapes)
  })
})

describe('ungroup, leaveGroup and recolorGroup', () => {
  const shapes = [shape('a', 0, { group_id: 'g' }), shape('b', 1, { group_id: 'g' }), shape('c', 2, { group_id: 'g' })]

  it('ungroups every member in place', () => {
    const out = ungroup([], shapes, 'g')
    expect(out.shapes_l0.map((s) => s.group_id)).toEqual(['', '', ''])
    expect(stack(out)).toEqual(['shape:a', 'shape:b', 'shape:c'])
  })

  it('takes one member out, and dissolves a group left with one', () => {
    const one = leaveGroup([], shapes, 'shape', 'b')
    expect(one.shapes_l0.map((s) => s.group_id)).toEqual(['g', '', 'g'])
    const two = leaveGroup(one.pins, one.shapes_l0, 'shape', 'a')
    expect(two.shapes_l0.map((s) => s.group_id)).toEqual(['', '', ''])
  })

  it('takes a pin out, leaving the others in', () => {
    const pins = [pin('p', 1_000_000, { group_id: 'g' }), pin('q', 1_000_001, { group_id: 'g' })]
    const out = leaveGroup(pins, [shape('a', 0, { group_id: 'g' })], 'pin', 'p')
    expect(out.pins.map((p) => p.group_id)).toEqual(['', 'g'])
    expect(out.shapes_l0.map((s) => s.group_id)).toEqual(['g'])
  })

  it('recolours pins and shape strokes', () => {
    const out = recolorGroup([pin('p', 1_000_000, { group_id: 'g' }), pin('q')], shapes, 'g', '#123456')
    expect(out.pins.map((p) => p.color)).toEqual(['#123456', 'red'])
    expect(out.shapes_l0.every((s) => s.stroke_color === '#123456')).toBe(true)
  })
})

describe('groupSummary and groupBounds', () => {
  const members = orderAnnotations(
    [pin('p', 1_000_000, { x: 50, y: 60, label: '' })],
    [shape('a', 0, { kind: 'freehand', x: 0, y: 10, w: 20, h: 5, label: '' }), shape('b', 1, { kind: 'freehand', x: 5, y: 0, w: 10, h: 10, label: 'Vessel' })],
  ).reverse()

  it('names a group by its first label and its kinds', () => {
    const s = groupSummary(members, (m) => (m.kind === 'pin' ? m.item.shape : m.item.kind))
    expect(s.label).toBe('Vessel')
    expect(s.counts).toEqual([['pin', 1], ['freehand', 2]])
  })

  it('boxes every member', () => {
    expect(groupBounds(members)).toEqual({ x: 0, y: 0, w: 50, h: 60 })
    expect(groupBounds([])).toBeNull()
  })
})

describe('addToGroup', () => {
  // Bottom → top: s1, [s2 s3] (group g), p1.
  const pins = [pin('p1', 10)]
  const shapes = [shape('s1', 0), shape('s2', 1, { group_id: 'g' }), shape('s3', 2, { group_id: 'g' })]

  it('puts a new member at the top of its group, the group staying put', () => {
    const out = addToGroup(pins, shapes, { kind: 'pin', item: pin('p2', 99) }, 'g')
    expect(stack(out)).toEqual(['shape:s1', 'shape:s2', 'shape:s3', 'pin:p2', 'pin:p1'])
    expect(out.pins.find((p) => p.id === 'p2')!.group_id).toBe('g')
    const shapeOut = addToGroup(pins, shapes, { kind: 'shape', item: shape('s4', 5) }, 'g')
    expect(stack(shapeOut)).toEqual(['shape:s1', 'shape:s2', 'shape:s3', 'shape:s4', 'pin:p1'])
  })

  it('adds it ungrouped, where its own z puts it, when the group is gone', () => {
    const out = addToGroup(pins, shapes, { kind: 'pin', item: pin('p2', 99, { group_id: 'x' }) }, 'gone')
    expect(stack(out)).toEqual(['shape:s1', 'shape:s2', 'shape:s3', 'pin:p1', 'pin:p2'])
    expect(out.pins[1].group_id).toBe('')
  })

  it('keeps a group whole when a new shape ties with its member', () => {
    // Dense z, as after a repack: s1, [s2 p1] (group g). A new shape gets
    // nextShapeZ = 1, the z of s2, and would sort between s2 and p1.
    const ps = [pin('p1', 2, { group_id: 'g' })]
    const ss = [shape('s1', 0), shape('s2', 1, { group_id: 'g' })]
    const out = addToGroup(ps, ss, { kind: 'shape', item: shape('s3', 1) }, '')
    expect(stack(out)).toEqual(['shape:s1', 'shape:s3', 'shape:s2', 'pin:p1'])
    expect(out.shapes_l0.find((s) => s.id === 's3')!.group_id).toBe('')
  })
})
