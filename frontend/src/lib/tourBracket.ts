import type { ShapePoint } from './api'

// Geometry of the line and bracket shape kinds, in level-0 pixels.
//
// A bracket is the "[" an author draws beside a structure to mark its extent:
// a straight spine plus two short arms at its ends, at right angles to it.
// It is stored as four vertices, drawn as one polyline:
//
//     points[0]  arm end at the spine's start
//     points[1]  spine start
//     points[2]  spine end
//     points[3]  arm end at the spine's end
//
// The author drags the spine. The arms go to the left of the drag direction
// as seen on screen (y grows downward), so dragging top to bottom draws "["
// and bottom to top draws "]". Their length is a share of the spine's, and
// Flip mirrors them across it.

// Arm length as a share of the spine: the default, and the range the
// editor's slider offers.
export const BRACKET_ARM_DEFAULT = 0.1
export const BRACKET_ARM_MIN = 0.05
export const BRACKET_ARM_MAX = 0.5

function length(a: ShapePoint, b: ShapePoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

// `end` moved onto the nearest multiple of 45° on screen around `start`
// (Shift while drawing), keeping the drag's length.
export function snapTo45(start: ShapePoint, end: ShapePoint, rotationDeg: number = 0): ShapePoint {
  const len = length(start, end)
  if (len === 0) return { ...end }
  const step = Math.PI / 4
  // The viewer turns the slide clockwise by rotationDeg, so a direction at
  // angle a on the slide shows at a + rotation on screen: snap that one.
  const turn = (rotationDeg * Math.PI) / 180
  const angle = Math.round((Math.atan2(end.y - start.y, end.x - start.x) + turn) / step) * step - turn
  // Round away the float noise of cos/sin so an axis-aligned snap is exact.
  const clean = (v: number) => Math.round(v * 1e9) / 1e9
  return { x: clean(start.x + len * Math.cos(angle)), y: clean(start.y + len * Math.sin(angle)) }
}

// The unit normal on the left of the direction start → end, on screen
// (y down): heading down the screen, the left is +x.
function leftNormal(start: ShapePoint, end: ShapePoint): ShapePoint {
  const len = length(start, end)
  if (len === 0) return { x: 0, y: 0 }
  return { x: (end.y - start.y) / len, y: -(end.x - start.x) / len }
}

// The four vertices of a bracket whose spine runs start → end, its arms
// `armRatio` of the spine long on the left of that direction.
export function bracketPoints(start: ShapePoint, end: ShapePoint, armRatio: number = BRACKET_ARM_DEFAULT): ShapePoint[] {
  const n = leftNormal(start, end)
  const arm = length(start, end) * clampArmRatio(armRatio)
  return [
    { x: start.x + n.x * arm, y: start.y + n.y * arm },
    { x: start.x, y: start.y },
    { x: end.x, y: end.y },
    { x: end.x + n.x * arm, y: end.y + n.y * arm },
  ]
}

export function clampArmRatio(r: number): number {
  if (!Number.isFinite(r)) return BRACKET_ARM_DEFAULT
  return Math.min(BRACKET_ARM_MAX, Math.max(BRACKET_ARM_MIN, r))
}

// Spine length of a stored bracket (or a line's length), in level-0 px.
export function spineLength(points: ShapePoint[]): number {
  if (points.length === 4) return length(points[1], points[2])
  if (points.length === 2) return length(points[0], points[1])
  return 0
}

// The same length in µm, given the slide's µm per pixel on each axis.
export function spineLengthUm(points: ShapePoint[], pixelSize: { x: number; y: number }): number {
  const ends = points.length === 4 ? [points[1], points[2]] : points.length === 2 ? points : null
  if (!ends) return 0
  return Math.hypot((ends[1].x - ends[0].x) * pixelSize.x, (ends[1].y - ends[0].y) * pixelSize.y)
}

// Arm length of a stored bracket as a share of its spine.
export function bracketArmRatio(points: ShapePoint[]): number {
  const spine = spineLength(points)
  if (points.length !== 4 || spine === 0) return BRACKET_ARM_DEFAULT
  return length(points[1], points[0]) / spine
}

// Which side its arms are on: true when they point to the left of the
// spine's direction (what bracketPoints draws).
function armsOnLeft(points: ShapePoint[]): boolean {
  const n = leftNormal(points[1], points[2])
  return (points[0].x - points[1].x) * n.x + (points[0].y - points[1].y) * n.y >= 0
}

// The bracket with its arms set to `armRatio` of the spine, on the side
// they are on now.
export function withArmRatio(points: ShapePoint[], armRatio: number): ShapePoint[] {
  if (points.length !== 4) return points
  const left = armsOnLeft(points)
  const out = bracketPoints(points[1], points[2], armRatio)
  return left ? out : mirrorArms(out)
}

// The bracket with its arms on the other side of the spine ("[" ↔ "]").
export function flipBracket(points: ShapePoint[]): ShapePoint[] {
  if (points.length !== 4) return points
  return mirrorArms(points)
}

function mirrorArms(points: ShapePoint[]): ShapePoint[] {
  const [a0, s0, s1, a1] = points
  return [
    { x: 2 * s0.x - a0.x, y: 2 * s0.y - a0.y },
    { ...s0 },
    { ...s1 },
    { x: 2 * s1.x - a1.x, y: 2 * s1.y - a1.y },
  ]
}
