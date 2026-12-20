import type { PinItem, Shape } from './api'
import type { AnnotationKind, OrderedAnnotation } from './tourLayers'
import { annotationBlocks } from './tourGroups'

// The tour editor's single annotation list (pins and shapes together).
//
// The list is the stacking order read from the top: row 1 paints above row 2,
// so the layer buttons move a row up or down the list. A group (lib/tourGroups)
// is one row, its members listed under it as "N-1", "N-2", … when it is open.
// Each row's number is its position in the list, and the canvas badges show
// the same numbers, so a badge and its row always agree (both renumber when
// the order changes).

// Stable identity of one annotation across both arrays: pin and shape ids
// come from separate generators, so the kind is part of the key.
export function annotationKey(kind: AnnotationKind, id: string): string {
  return `${kind}:${id}`
}

// A group's row.
export function groupKey(groupId: string): string {
  return `group:${groupId}`
}

export type ItemRow =
  | { kind: 'pin'; key: string; number: string; item: PinItem }
  | { kind: 'shape'; key: string; number: string; item: Shape }

export type GroupRow = {
  kind: 'group'
  key: string
  number: string
  groupId: string
  // Top of the stack first, numbered "N-1", "N-2", …
  members: ItemRow[]
  // The same members as stack entries (for lib/tourGroups' summaries).
  entries: OrderedAnnotation[]
}

export type AnnotationRow = ItemRow | GroupRow

function itemRow(entry: OrderedAnnotation, number: string): ItemRow {
  return entry.kind === 'pin'
    ? { kind: 'pin', key: annotationKey('pin', entry.item.id), number, item: entry.item }
    : { kind: 'shape', key: annotationKey('shape', entry.item.id), number, item: entry.item }
}

// Rows top of the stack first, numbered from 1.
export function annotationRows(pins: PinItem[], shapes: Shape[]): AnnotationRow[] {
  return annotationBlocks(pins, shapes)
    .reverse()
    .map((block, i): AnnotationRow => {
      const number = String(i + 1)
      if (block.groupId === null) return itemRow(block.entries[0], number)
      const entries = block.entries.slice().reverse()
      return {
        kind: 'group',
        key: groupKey(block.groupId),
        number,
        groupId: block.groupId,
        members: entries.map((e, k) => itemRow(e, `${number}-${k + 1}`)),
        entries,
      }
    })
}

// The group whose members the list shows: `openKey` names it, or one of its
// members. null when no group is open.
export function openGroupId(rows: AnnotationRow[], openKey: string | null): string | null {
  if (!openKey) return null
  for (const row of rows) {
    if (row.kind !== 'group') continue
    if (row.key === openKey || row.members.some((m) => m.key === openKey)) return row.groupId
  }
  return null
}

// annotation key → the badge the canvas shows on it: its row's number. A
// closed group shows one badge, on its topmost member; an open one numbers
// every member ("N-1", …). Members without a badge are absent.
export function annotationNumbers(pins: PinItem[], shapes: Shape[], openGroup: string | null = null): Map<string, string> {
  const out = new Map<string, string>()
  for (const row of annotationRows(pins, shapes)) {
    if (row.kind !== 'group') out.set(row.key, row.number)
    else if (row.groupId === openGroup) row.members.forEach((m) => out.set(m.key, m.number))
    else out.set(row.members[0].key, row.number)
  }
  return out
}

// The annotations `keys` stand for, as annotation keys in list order: a
// group's key stands for every member.
export function expandKeys(pins: PinItem[], shapes: Shape[], keys: readonly string[]): string[] {
  const wanted = new Set(keys)
  const out: string[] = []
  for (const row of annotationRows(pins, shapes)) {
    if (row.kind === 'group') {
      if (wanted.has(row.key)) out.push(...row.members.map((m) => m.key))
      else row.members.forEach((m) => { if (wanted.has(m.key)) out.push(m.key) })
    } else if (wanted.has(row.key)) {
      out.push(row.key)
    }
  }
  return out
}

// The annotations left once `keys` (annotation keys) are removed.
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

// The keys of `keys` that still name a row of the list (a group, or a loose
// annotation), in list order. The selection is kept as row keys, so a row
// removed underneath it (deleted, grouped, ungrouped, or the step reloaded)
// simply drops out.
export function existingKeys(pins: PinItem[], shapes: Shape[], keys: readonly string[]): string[] {
  const wanted = new Set(keys)
  return annotationRows(pins, shapes).map((row) => row.key).filter((k) => wanted.has(k))
}
