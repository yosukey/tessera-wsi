import type { PinItem, Shape } from './api'
import { annotationKey } from './tourAnnotationList'

// Move annotations of a step by (dx, dy) level-0 pixels. `keys` are annotation
// keys (lib/tourAnnotationList); a group is moved by naming every member. A
// stroke's, line's or bracket's vertices go along with its box, whose size
// stays as it is, and nothing else changes: not the stack, not the groups.
// Annotations not named are returned as the same objects.
export function moveAnnotations(
  pins: PinItem[],
  shapes: Shape[],
  keys: ReadonlySet<string>,
  dx: number,
  dy: number,
): { pins: PinItem[]; shapes_l0: Shape[] } {
  if (dx === 0 && dy === 0) return { pins, shapes_l0: shapes }
  return {
    pins: pins.map((p) => (keys.has(annotationKey('pin', p.id)) ? { ...p, x: p.x + dx, y: p.y + dy } : p)),
    shapes_l0: shapes.map((s) => (keys.has(annotationKey('shape', s.id))
      ? { ...s, x: s.x + dx, y: s.y + dy, points: s.points.map((pt) => ({ ...pt, x: pt.x + dx, y: pt.y + dy })) }
      : s)),
  }
}

// Rounding a vertex and its box pick up apart from each other as both are
// moved, in level-0 px: far below what shows, far above float noise.
const SHIFT_TOLERANCE_PX = 1e-3

// Whether `b` is `a` somewhere else, and otherwise the same.
function isShifted(a: PinItem | Shape, b: PinItem | Shape): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof Shape)[])
  const [from, to] = [a as Shape, b as Shape]
  for (const k of keys) {
    if (k !== 'x' && k !== 'y' && k !== 'points' && from[k] !== to[k]) return false
  }
  if (from.points === to.points) return !from.points?.length || (from.x === to.x && from.y === to.y)
  if (from.points?.length !== to.points?.length) return false
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  return from.points.every((p, i) =>
    Math.abs(to.points[i].x - p.x - dx) < SHIFT_TOLERANCE_PX && Math.abs(to.points[i].y - p.y - dy) < SHIFT_TOLERANCE_PX)
}

function shiftedKeys(kind: 'pin' | 'shape', from: (PinItem | Shape)[], to: (PinItem | Shape)[]): string[] | null {
  if (from.length !== to.length) return null
  const out: string[] = []
  for (let i = 0; i < to.length; i++) {
    if (to[i] === from[i]) continue
    if (!isShifted(from[i], to[i])) return null
    out.push(annotationKey(kind, to[i].id))
  }
  return out
}

// The annotation keys of what moved between two states of a step's
// annotations, or null when nothing did or anything else changed too. A move
// leaves every annotation looking as it did, so the canvas can place those
// anew instead of drawing the whole step again.
export function movedOnly(
  from: { pins: PinItem[]; shapes_l0: Shape[] },
  to: { pins: PinItem[]; shapes_l0: Shape[] },
): string[] | null {
  const pins = shiftedKeys('pin', from.pins, to.pins)
  const shapes = pins && shiftedKeys('shape', from.shapes_l0, to.shapes_l0)
  if (!pins || !shapes || pins.length + shapes.length === 0) return null
  return [...pins, ...shapes]
}
