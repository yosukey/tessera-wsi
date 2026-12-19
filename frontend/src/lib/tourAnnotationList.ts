import type { PinItem, Shape } from './api'
import { orderAnnotations, type AnnotationKind } from './tourLayers'

// The tour editor's single annotation list (pins and shapes together).
//
// The list is the stacking order read from the top: row 1 paints above row 2,
// so the layer buttons move a row up or down the list. Each row's number is
// its position in that list, and the canvas badges show the same numbers, so
// a badge and its row always agree (both renumber when the order changes).

// Stable identity of one annotation across both arrays: pin and shape ids
// come from separate generators, so the kind is part of the key.
export function annotationKey(kind: AnnotationKind, id: string): string {
  return `${kind}:${id}`
}

export type AnnotationRow =
  | { kind: 'pin'; key: string; number: string; item: PinItem }
  | { kind: 'shape'; key: string; number: string; item: Shape }

// Rows top of the stack first, numbered from 1.
export function annotationRows(pins: PinItem[], shapes: Shape[]): AnnotationRow[] {
  return orderAnnotations(pins, shapes)
    .reverse()
    .map((entry, i): AnnotationRow => (entry.kind === 'pin'
      ? { kind: 'pin', key: annotationKey('pin', entry.item.id), number: String(i + 1), item: entry.item }
      : { kind: 'shape', key: annotationKey('shape', entry.item.id), number: String(i + 1), item: entry.item }))
}

// key → the number its row (and its canvas badge) shows.
export function annotationNumbers(pins: PinItem[], shapes: Shape[]): Map<string, string> {
  return new Map(annotationRows(pins, shapes).map((row) => [row.key, row.number]))
}

// The annotations left once `keys` are removed.
export function removeAnnotations(
  pins: PinItem[],
  shapes: Shape[],
  keys: ReadonlySet<string>,
): { pins: PinItem[]; shapes_l0: Shape[] } {
  return {
    pins: pins.filter((p) => !keys.has(annotationKey('pin', p.id))),
    shapes_l0: shapes.filter((s) => !keys.has(annotationKey('shape', s.id))),
  }
}

// The keys of `keys` that still name an annotation, in list order. Selection
// and the open row are kept as keys, so an annotation removed underneath them
// (deleted, or the step reloaded) simply drops out.
export function existingKeys(pins: PinItem[], shapes: Shape[], keys: readonly string[]): string[] {
  const wanted = new Set(keys)
  return annotationRows(pins, shapes).map((row) => row.key).filter((k) => wanted.has(k))
}
