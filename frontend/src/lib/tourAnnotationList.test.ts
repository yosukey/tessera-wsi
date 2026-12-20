import { describe, expect, it } from 'vitest'
import { pin, shape } from '../test/annotations'
import { annotationKey, annotationNumbers, annotationRows, existingKeys, expandKeys, openGroupId, removeAnnotations } from './tourAnnotationList'

describe('annotationRows', () => {
  it('lists the top of the stack first and numbers rows from 1', () => {
    const rows = annotationRows([pin('p1'), pin('p2')], [shape('s1'), shape('s2', 5)])
    expect(rows.map((r) => [r.key, r.number])).toEqual([
      ['pin:p2', '1'], ['pin:p1', '2'], ['shape:s2', '3'], ['shape:s1', '4'],
    ])
  })

  it('follows z across kinds', () => {
    const rows = annotationRows([pin('p1', 1)], [shape('s1', 2)])
    expect(rows.map((r) => r.key)).toEqual(['shape:s1', 'pin:p1'])
  })

  it('is empty for an empty step', () => {
    expect(annotationRows([], [])).toEqual([])
  })
})

describe('annotationNumbers', () => {
  it('maps each key to its row number', () => {
    const numbers = annotationNumbers([pin('a')], [shape('a')])
    expect(numbers.get(annotationKey('pin', 'a'))).toBe('1')
    expect(numbers.get(annotationKey('shape', 'a'))).toBe('2')
  })
})

describe('removeAnnotations', () => {
  it('keeps pins and shapes apart even when their ids match', () => {
    const out = removeAnnotations([pin('a'), pin('b')], [shape('a')], new Set(['pin:a']))
    expect(out.pins.map((p) => p.id)).toEqual(['b'])
    expect(out.shapes_l0.map((s) => s.id)).toEqual(['a'])
  })
})

describe('existingKeys', () => {
  it('drops keys that no longer name an annotation and returns list order', () => {
    const keys = existingKeys([pin('p1'), pin('p2')], [shape('s1')], ['shape:s1', 'pin:gone', 'pin:p1', 'pin:p2'])
    expect(keys).toEqual(['pin:p2', 'pin:p1', 'shape:s1'])
  })
})

describe('groups in the list', () => {
  const pins = [pin('p1', 10)]
  const shapes = [shape('a', 1, { group_id: 'g' }), shape('b', 2, { group_id: 'g' }), shape('c', 3)]

  it('list a group as one row, its members numbered under it', () => {
    const rows = annotationRows(pins, shapes)
    expect(rows.map((r) => [r.key, r.number])).toEqual([['pin:p1', '1'], ['shape:c', '2'], ['group:g', '3']])
    const group = rows[2]
    if (group.kind !== 'group') throw new Error('not a group')
    expect(group.members.map((m) => [m.key, m.number])).toEqual([['shape:b', '3-1'], ['shape:a', '3-2']])
  })

  it('badge a closed group once, and every member of the open one', () => {
    expect([...annotationNumbers(pins, shapes)]).toEqual([['pin:p1', '1'], ['shape:c', '2'], ['shape:b', '3']])
    expect(annotationNumbers(pins, shapes, 'g').get('shape:a')).toBe('3-2')
  })

  it('know which group is open, from its row or a member', () => {
    const rows = annotationRows(pins, shapes)
    expect(openGroupId(rows, 'group:g')).toBe('g')
    expect(openGroupId(rows, 'shape:a')).toBe('g')
    expect(openGroupId(rows, 'shape:c')).toBeNull()
    expect(openGroupId(rows, null)).toBeNull()
  })

  it('expand a group key to its members', () => {
    expect(expandKeys(pins, shapes, ['group:g', 'pin:p1'])).toEqual(['pin:p1', 'shape:b', 'shape:a'])
    expect(expandKeys(pins, shapes, ['shape:a'])).toEqual(['shape:a'])
  })

  it('keep a group in the selection only while it exists', () => {
    expect(existingKeys(pins, shapes, ['group:g', 'shape:a'])).toEqual(['group:g'])
    expect(existingKeys(pins, [shapes[0], shapes[2]], ['group:g', 'shape:a'])).toEqual(['shape:a'])
  })
})
