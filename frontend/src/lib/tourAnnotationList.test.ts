import { describe, expect, it } from 'vitest'
import { pin, shape } from '../test/annotations'
import { annotationKey, annotationNumbers, annotationRows, existingKeys, removeAnnotations } from './tourAnnotationList'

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
