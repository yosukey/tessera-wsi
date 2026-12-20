import type { PinItem, Shape, ShapePoint } from './api'
import { annotationKey } from './tourAnnotationList'
import { orderAnnotations } from './tourLayers'
import { normalizePinShape, normalizeRotationDeg } from './tourPins'
import { freehandDrawnPoints, normalizeShapeKind } from './tourShapes'

// Which annotation a click on the editor's canvas lands on.
//
// Everything is measured in screen pixels, where the click is: `toScreen`
// maps a level-0 image point to the viewer's pixels (zoom and rotation
// included). Pin graphics are fixed-size screen sprites (a marker stays
// upright, an arrow keeps its placed angle), so they are tested as such.
//
// A click on an annotation's outline or stroke, or on a pin, picks the
// topmost one there. Only when it touches none does it fall through to the
// inside of a closed shape (rectangle, circle, filled freehand), and then to
// the smallest one, so a small shape inside a large one stays reachable.

export type ScreenPoint = { x: number; y: number }

// How far from a stroke a click still counts, in screen px.
export const HIT_TOLERANCE_PX = 6

// Points around an ellipse, for its outline.
const ELLIPSE_STEPS = 48

function distToSegment(p: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

function distToPolyline(p: ScreenPoint, pts: ScreenPoint[], closed: boolean): number {
  if (pts.length === 0) return Infinity
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y)
  let best = Infinity
  for (let i = 1; i < pts.length; i++) best = Math.min(best, distToSegment(p, pts[i - 1], pts[i]))
  if (closed) best = Math.min(best, distToSegment(p, pts[pts.length - 1], pts[0]))
  return best
}

// Even-odd rule.
function inside(p: ScreenPoint, poly: ScreenPoint[]): boolean {
  let hit = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit
  }
  return hit
}

function area(poly: ScreenPoint[]): number {
  let s = 0
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y)
  return Math.abs(s) / 2
}

// A pin's sprite: hit when the click is on it (with the tolerance).
function hitsPin(pin: PinItem, click: ScreenPoint, toScreen: (p: ShapePoint) => ScreenPoint, tol: number): boolean {
  const tip = toScreen({ x: pin.x, y: pin.y })
  const shape = normalizePinShape(pin.shape)
  if (shape === 'pin') {
    // A 24×32 marker standing on its tip: a round head (r 11) centred 20 px
    // above the tip, narrowing down to it.
    const head = { x: tip.x, y: tip.y - 20 }
    return Math.hypot(click.x - head.x, click.y - head.y) <= 11 + tol || distToSegment(click, head, tip) <= 4 + tol
  }
  if (shape === 'arrow') {
    // 30 px from the tip to the tail, at the placed angle (0° points down).
    const rad = (normalizeRotationDeg(pin.rotation_deg) * Math.PI) / 180
    const tail = { x: tip.x + 30 * Math.sin(rad), y: tip.y - 30 * Math.cos(rad) }
    return distToSegment(click, tip, tail) <= 7 + tol
  }
  // A 14 px dot centred on the point.
  return Math.hypot(click.x - tip.x, click.y - tip.y) <= 7 + tol
}

// A shape's outline in screen px and whether it encloses an area.
function shapeOutline(sh: Shape, toScreen: (p: ShapePoint) => ScreenPoint): { pts: ScreenPoint[]; closed: boolean } {
  const kind = normalizeShapeKind(sh.kind)
  if (kind === 'rect') {
    return {
      pts: [
        { x: sh.x, y: sh.y }, { x: sh.x + sh.w, y: sh.y },
        { x: sh.x + sh.w, y: sh.y + sh.h }, { x: sh.x, y: sh.y + sh.h },
      ].map(toScreen),
      closed: true,
    }
  }
  if (kind === 'circle') {
    const cx = sh.x + sh.w / 2
    const cy = sh.y + sh.h / 2
    const pts: ScreenPoint[] = []
    for (let i = 0; i < ELLIPSE_STEPS; i++) {
      const a = (2 * Math.PI * i) / ELLIPSE_STEPS
      pts.push(toScreen({ x: cx + (sh.w / 2) * Math.cos(a), y: cy + (sh.h / 2) * Math.sin(a) }))
    }
    return { pts, closed: true }
  }
  const points = Array.isArray(sh.points) ? sh.points : []
  // A filled freehand is a closed area; a stroke, line or bracket is not.
  const closed = kind === 'freehand' && sh.fill_enabled
  // A smoothed stroke is drawn off its stored points: follow the drawn line.
  const drawn = kind === 'freehand' ? freehandDrawnPoints(points, closed, sh.smoothing) : points
  return { pts: drawn.map(toScreen), closed }
}

// The annotationKey of the annotation under `click`, or null.
export function hitTestAnnotations(
  pins: PinItem[],
  shapes: Shape[],
  click: ScreenPoint,
  toScreen: (p: ShapePoint) => ScreenPoint,
  tolerance: number = HIT_TOLERANCE_PX,
): string | null {
  const topFirst = orderAnnotations(pins, shapes).reverse()
  let within: { key: string; area: number } | null = null
  for (const entry of topFirst) {
    const key = annotationKey(entry.kind, entry.item.id)
    if (entry.kind === 'pin') {
      if (hitsPin(entry.item, click, toScreen, tolerance)) return key
      continue
    }
    const { pts, closed } = shapeOutline(entry.item, toScreen)
    if (distToPolyline(click, pts, closed) <= tolerance) return key
    if (closed && pts.length >= 3 && inside(click, pts)) {
      const a = area(pts)
      // Strictly smaller: of two the same size, the upper one wins.
      if (!within || a < within.area) within = { key, area: a }
    }
  }
  return within?.key ?? null
}
