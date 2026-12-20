import type { PinItem, Shape } from './api'
import { applyOrder, orderAnnotations, type LayerMove, type OrderedAnnotation } from './tourLayers'
import { makeUid } from './uid'

// Annotation groups in the tour editor.
//
// Pins and shapes of one step that share a `group_id` are one annotation to
// the editor: listed as one row, moved up and down the stack as a block,
// copied, recoloured and deleted together. A bracket built from three lines
// or a curved arrow drawn as several strokes stays one thing to handle.
// Viewers draw the members as they are. The rules, which normalizeGroups
// restores after any edit:
//
//   - groups are flat (an item is in one group or none);
//   - a group has two or more members (one left alone is ungrouped);
//   - its members are adjacent in the stack, gathered where its topmost
//     member is.

export type Annotations = { pins: PinItem[]; shapes_l0: Shape[] }

export function makeGroupId(): string {
  return makeUid('grp')
}

function groupOf(entry: OrderedAnnotation): string {
  return entry.item.group_id || ''
}

// The stack, bottom → top, with every group's members moved up next to its
// topmost member (keeping their order). `live` names the groups to gather.
function gathered(ordered: OrderedAnnotation[], live: ReadonlySet<string>): OrderedAnnotation[] {
  const members = new Map<string, OrderedAnnotation[]>()
  const top = new Map<string, OrderedAnnotation>()
  for (const e of ordered) {
    const g = groupOf(e)
    if (!live.has(g)) continue
    const list = members.get(g)
    if (list) list.push(e)
    else members.set(g, [e])
    top.set(g, e)
  }
  const out: OrderedAnnotation[] = []
  for (const e of ordered) {
    const g = groupOf(e)
    if (!live.has(g)) out.push(e)
    else if (top.get(g) === e) out.push(...members.get(g)!)
  }
  return out
}

function liveGroups(pins: PinItem[], shapes: Shape[]): Set<string> {
  const count = new Map<string, number>()
  for (const item of [...pins, ...shapes]) {
    const g = item.group_id || ''
    if (g) count.set(g, (count.get(g) ?? 0) + 1)
  }
  return new Set([...count].filter(([, n]) => n >= 2).map(([g]) => g))
}

// The annotations with the rules above restored: a group down to one member
// is dissolved, and members that drifted apart in the stack are gathered.
// Returns the inputs themselves when they already follow the rules.
export function normalizeGroups(pins: PinItem[], shapes: Shape[]): Annotations {
  const live = liveGroups(pins, shapes)
  const strays = (item: PinItem | Shape) => !!item.group_id && !live.has(item.group_id)
  let nextPins = pins.some(strays) ? pins.map((p) => (strays(p) ? { ...p, group_id: '' } : p)) : pins
  let nextShapes = shapes.some(strays) ? shapes.map((s) => (strays(s) ? { ...s, group_id: '' } : s)) : shapes
  const ordered = orderAnnotations(nextPins, nextShapes)
  const order = gathered(ordered, live)
  if (order.some((e, i) => e !== ordered[i])) {
    const repacked = applyOrder(nextPins, nextShapes, order)
    nextPins = repacked.pins
    nextShapes = repacked.shapes_l0
  }
  return { pins: nextPins, shapes_l0: nextShapes }
}

// One row of the list: a group's members, or one ungrouped annotation.
export type Block = { groupId: string | null; entries: OrderedAnnotation[] }

// The stack as blocks, bottom → top. Members come out adjacent whether or
// not the stored order has them so (see normalizeGroups).
export function annotationBlocks(pins: PinItem[], shapes: Shape[]): Block[] {
  const live = liveGroups(pins, shapes)
  const blocks: Block[] = []
  for (const e of gathered(orderAnnotations(pins, shapes), live)) {
    const g = groupOf(e)
    const last = blocks[blocks.length - 1]
    if (live.has(g) && last && last.groupId === g) last.entries.push(e)
    else blocks.push({ groupId: live.has(g) ? g : null, entries: [e] })
  }
  return blocks
}

// Move a block up or down the stack: a group with every member, or one
// ungrouped annotation. `match` picks the block.
export function moveBlock(
  pins: PinItem[],
  shapes: Shape[],
  match: (block: Block) => boolean,
  move: LayerMove,
): Annotations {
  const blocks = annotationBlocks(pins, shapes)
  const pos = blocks.findIndex(match)
  if (pos < 0) return { pins, shapes_l0: shapes }
  const next = blocks.slice()
  const [block] = next.splice(pos, 1)
  const at = move === 'front' ? next.length
    : move === 'back' ? 0
    : move === 'forward' ? Math.min(pos + 1, next.length)
    : Math.max(pos - 1, 0)
  next.splice(at, 0, block)
  return applyOrder(pins, shapes, next.flatMap((b) => b.entries))
}

// Put the named annotations into one new group (any groups they were in are
// merged into it: groups don't nest). Fewer than two leaves them as they are.
export function groupTogether(
  pins: PinItem[],
  shapes: Shape[],
  pinIds: ReadonlySet<string>,
  shapeIds: ReadonlySet<string>,
  groupId: string = makeGroupId(),
): Annotations & { groupId: string | null } {
  if (pinIds.size + shapeIds.size < 2) return { pins, shapes_l0: shapes, groupId: null }
  const out = normalizeGroups(
    pins.map((p) => (pinIds.has(p.id) ? { ...p, group_id: groupId } : p)),
    shapes.map((s) => (shapeIds.has(s.id) ? { ...s, group_id: groupId } : s)),
  )
  return { ...out, groupId }
}

// A new annotation drawn into a group ("Draw into this group"): it joins at
// the top of the group, which stays where it is in the stack. With no such
// group it is added as it is, ungrouped.
export function addToGroup(
  pins: PinItem[],
  shapes: Shape[],
  added: { kind: 'pin'; item: PinItem } | { kind: 'shape'; item: Shape },
  groupId: string,
): Annotations {
  const ordered = orderAnnotations(pins, shapes)
  let at = -1
  ordered.forEach((e, i) => { if (groupId && groupOf(e) === groupId) at = i })
  const group_id = at < 0 ? '' : groupId
  const nextPins = added.kind === 'pin' ? [...pins, { ...added.item, group_id }] : pins
  const nextShapes = added.kind === 'shape' ? [...shapes, { ...added.item, group_id }] : shapes
  // Ungrouped, it goes where its own z puts it. That z can tie with a member
  // and land inside a group that spans the shape/pin boundary, so gather.
  if (at < 0) return normalizeGroups(nextPins, nextShapes)
  const entry: OrderedAnnotation = added.kind === 'pin'
    ? { kind: 'pin', item: nextPins[nextPins.length - 1], index: nextPins.length - 1 }
    : { kind: 'shape', item: nextShapes[nextShapes.length - 1], index: nextShapes.length - 1 }
  return applyOrder(nextPins, nextShapes, [...ordered.slice(0, at + 1), entry, ...ordered.slice(at + 1)])
}

// Dissolve a group: its members stay where they are, ungrouped.
export function ungroup(pins: PinItem[], shapes: Shape[], groupId: string): Annotations {
  return {
    pins: pins.map((p) => (p.group_id === groupId ? { ...p, group_id: '' } : p)),
    shapes_l0: shapes.map((s) => (s.group_id === groupId ? { ...s, group_id: '' } : s)),
  }
}

// Take one annotation out of its group (the group dissolves if one is left).
export function leaveGroup(pins: PinItem[], shapes: Shape[], kind: 'pin' | 'shape', id: string): Annotations {
  return normalizeGroups(
    kind === 'pin' ? pins.map((p) => (p.id === id ? { ...p, group_id: '' } : p)) : pins,
    kind === 'shape' ? shapes.map((s) => (s.id === id ? { ...s, group_id: '' } : s)) : shapes,
  )
}

// Give every member of a group one colour: a pin's colour, a shape's stroke.
export function recolorGroup(pins: PinItem[], shapes: Shape[], groupId: string, color: string): Annotations {
  return {
    pins: pins.map((p) => (p.group_id === groupId ? { ...p, color } : p)),
    shapes_l0: shapes.map((s) => (s.group_id === groupId ? { ...s, stroke_color: color } : s)),
  }
}

// What a group's name is made of: the first label among its members (top
// of the stack first), and how many of each kind it holds, in the order the
// kinds first appear. `kindOf` names an annotation's kind.
export function groupSummary(
  members: OrderedAnnotation[],
  kindOf: (entry: OrderedAnnotation) => string,
): { label: string; counts: [string, number][] } {
  const label = members.map((m) => (m.item.label || '').trim()).find((l) => l !== '') ?? ''
  const counts = new Map<string, number>()
  for (const m of members) {
    const k = kindOf(m)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return { label, counts: [...counts] }
}

// The box around a group's members in level-0 px (a pin counts as its point).
export function groupBounds(members: OrderedAnnotation[]): { x: number; y: number; w: number; h: number } | null {
  if (members.length === 0) return null
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const m of members) {
    const x0 = m.item.x
    const y0 = m.item.y
    const x1 = m.kind === 'shape' ? m.item.x + m.item.w : x0
    const y1 = m.kind === 'shape' ? m.item.y + m.item.h : y0
    minX = Math.min(minX, x0); minY = Math.min(minY, y0)
    maxX = Math.max(maxX, x1); maxY = Math.max(maxY, y1)
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}
