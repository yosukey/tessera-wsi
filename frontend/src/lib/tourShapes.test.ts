// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  MAX_FREEHAND_POINTS,
  applyShapeLabelTransforms,
  applyShapeLabelTransformsAll,
  capFreehandPoints,
  createShapeOverlay,
  findOverCapShape,
  freehandStroke,
  normalizeShape,
  resolveShapeColor,
} from './tourShapes'
import { PIN_COLORS } from './tourPins'

type P = { x: number; y: number }

// A long wiggly stroke sampled every ~1.2 image px.
function wiggle(n: number): P[] {
  const pts: P[] = []
  for (let i = 0; i < n; i++) pts.push({ x: i * 1.2, y: 40 * Math.sin(i / 25) })
  return pts
}

function distToSegment(p: P, a: P, b: P) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const L = dx * dx + dy * dy
  const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

describe('freehand point cap', () => {
  it('matches the server limit', () => {
    // services/app/wsi_app/schemas.py rejects shapes above this.
    expect(MAX_FREEHAND_POINTS).toBe(4096)
  })

  it('keeps a stroke under the cap exactly as sampled', () => {
    const raw = wiggle(500)
    const s = freehandStroke(raw[0], 1)
    raw.slice(1).forEach((p) => s.add(p))
    expect(s.points()).toEqual(raw)
  })

  it('never exceeds the cap and never cuts the tail', () => {
    for (const n of [4097, 10_000, 50_000]) {
      const raw = wiggle(n)
      const s = freehandStroke(raw[0], 1)
      for (const p of raw.slice(1)) {
        s.add(p)
      }
      const pts = s.points()
      expect(pts.length).toBeLessThanOrEqual(MAX_FREEHAND_POINTS)
      expect(pts[0]).toBe(raw[0])
      expect(pts[pts.length - 1]).toBe(raw[raw.length - 1])
      // Thinned, not truncated: far more than a token handful of vertices.
      expect(pts.length).toBeGreaterThan(MAX_FREEHAND_POINTS / 2)
    }
  })

  it('drops jitter below the minimum spacing', () => {
    const s = freehandStroke({ x: 0, y: 0 }, 1)
    expect(s.add({ x: 0.5, y: 0 })).toBe(false)
    expect(s.add({ x: 2, y: 0 })).toBe(true)
    expect(s.points()).toEqual([{ x: 0, y: 0 }, { x: 2, y: 0 }])
  })

  it('caps other strokes with bounded error, keeping both ends', () => {
    const raw = wiggle(20_000)
    const capped = capFreehandPoints(raw)
    expect(capped.length).toBeLessThanOrEqual(MAX_FREEHAND_POINTS)
    expect(capped[0]).toBe(raw[0])
    expect(capped[capped.length - 1]).toBe(raw[raw.length - 1])
    // Every raw sample lies close to the kept polyline.
    const idx = new Map(raw.map((p, i) => [p, i] as const))
    let worst = 0
    for (let j = 0; j + 1 < capped.length; j++) {
      const a = idx.get(capped[j])!
      const b = idx.get(capped[j + 1])!
      for (let i = a; i <= b; i++) worst = Math.max(worst, distToSegment(raw[i], capped[j], capped[j + 1]))
    }
    expect(worst).toBeLessThan(10)
    expect(capFreehandPoints(raw.slice(0, 10))).toEqual(raw.slice(0, 10))
  })

  it('normalizeShape caps freehand points; findOverCapShape names the culprit', () => {
    const big = wiggle(9000)
    const shape = normalizeShape({ id: 's1', kind: 'freehand', x: 0, y: 0, w: 1, h: 1, points: big })
    expect(shape.points.length).toBeLessThanOrEqual(MAX_FREEHAND_POINTS)
    const ok = normalizeShape({ id: 'a', kind: 'rect', x: 0, y: 0, w: 1, h: 1 })
    expect(findOverCapShape([ok, shape])).toBe(-1)
    expect(findOverCapShape([ok, { ...shape, points: big }])).toBe(1)
  })
})

describe('resolveShapeColor', () => {
  it.each(['#abc', '#abcd', '#aabbcc', '#aabbcc80'])('passes the valid CSS hex %s through', (c) => {
    expect(resolveShapeColor(c)).toBe(c)
  })

  it.each(['#abcde', '#aabbccd'])('falls back to the palette for the invalid %s', (c) => {
    expect(resolveShapeColor(c)).toBe(PIN_COLORS.red)
  })
})

describe('line and bracket shapes', () => {
  const bracket = {
    id: 'b', kind: 'bracket' as const, x: 0, y: 0, w: 40, h: 400, stroke_color: 'red',
    // Smoothing and fill are freehand settings; a bracket ignores them.
    fill_enabled: true, smoothing: true,
    points: [{ x: 40, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 400 }, { x: 40, y: 400 }],
  }

  it('keeps their points and has no group by default', () => {
    const sh = normalizeShape(bracket)
    expect(sh.kind).toBe('bracket')
    expect(sh.points).toEqual(bracket.points)
    expect(sh.group_id).toBe('')
    expect(normalizeShape({ ...bracket, group_id: 'g1' }).group_id).toBe('g1')
  })

  it('drops points from the box kinds, and reads an unknown kind as a rectangle', () => {
    expect(normalizeShape({ ...bracket, kind: 'rect' }).points).toEqual([])
    expect(normalizeShape({ ...bracket, kind: 'hexagon' as never }).kind).toBe('rect')
  })

  it('draws straight, unfilled segments through every point', () => {
    const { root } = createShapeOverlay(normalizeShape(bracket), null)
    const path = root.querySelector('path')!
    expect(path.getAttribute('d')).toBe('M 40 0 L 0 0 L 0 400 L 40 400')
    expect(path.getAttribute('fill')).toBe('none')
    const line = createShapeOverlay(normalizeShape({ ...bracket, kind: 'line', points: bracket.points.slice(1, 3) }), null)
    expect(line.root.querySelector('path')!.getAttribute('d')).toBe('M 0 0 L 0 400')
  })

  it('give their points as shares of the box, for the label to follow; other kinds give none', () => {
    expect(createShapeOverlay(normalizeShape(bracket), '#1').outline).toEqual([
      { x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 },
    ])
    const stroke = { ...bracket, kind: 'freehand' as const }
    expect(createShapeOverlay(normalizeShape(stroke), '#1').outline).toBeNull()
  })

  it('place a straight up-and-down or side-to-side line in the middle of its flat box', () => {
    const upright = { ...bracket, kind: 'line' as const, x: 10, y: 0, w: 0, h: 100, points: [{ x: 10, y: 0 }, { x: 10, y: 100 }] }
    expect(createShapeOverlay(normalizeShape(upright), '#1').outline).toEqual([{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }])
    const flat = { ...bracket, kind: 'line' as const, x: 0, y: 20, w: 100, h: 0, points: [{ x: 0, y: 20 }, { x: 100, y: 20 }] }
    expect(createShapeOverlay(normalizeShape(flat), '#1').outline).toEqual([{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }])
  })
})

describe('freehand strokes', () => {
  const stroke = (smoothing: boolean) => createShapeOverlay(normalizeShape({
    id: 'f', kind: 'freehand', x: 0, y: -40, w: 120, h: 80, stroke_color: 'red', smoothing, points: wiggle(100),
  }), null).root.querySelector('path')!.getAttribute('d')!

  it('are drawn through their points as sampled when smoothing is off, and as a curve when on', () => {
    expect(stroke(false)).toMatch(/^M [^C]* L /)
    expect(stroke(false)).not.toContain('C')
    expect(stroke(true)).toContain(' C ')
  })
})

describe('shape badge placement', () => {
  // jsdom lays nothing out: give the overlay and its label their sizes.
  function sized(w: number, h: number, labelWidth: number, label_position: 'above' | 'below') {
    const overlay = createShapeOverlay(normalizeShape({ id: 's', x: 0, y: 0, w: 10, h: 10, label: 'Invasion', label_position }), '#1')
    Object.defineProperty(overlay.root, 'offsetWidth', { value: w })
    Object.defineProperty(overlay.root, 'offsetHeight', { value: h })
    Object.defineProperty(overlay.labelEl!, 'offsetWidth', { value: labelWidth })
    applyShapeLabelTransforms(overlay, 0)
    return overlay.badgeEl!.style.left
  }

  it('sits at the shape\'s top-left corner', () => {
    expect(sized(200, 100, 60, 'above')).toBe('-104px')
  })

  it('stays clear of a label wider than the shape above it', () => {
    expect(sized(20, 300, 80, 'above')).toBe('-44px')
    // A label below is out of its way.
    expect(sized(20, 300, 80, 'below')).toBe('-14px')
  })

  // A "/" line across a 100×100 box, on a view turned 45°: level on screen.
  function turned(kind: 'line' | 'rect') {
    const overlay = createShapeOverlay(normalizeShape({
      id: 's', kind, x: 0, y: 0, w: 100, h: 100, label: 'Invasion', label_position: 'above',
      points: kind === 'line' ? [{ x: 0, y: 100 }, { x: 100, y: 0 }] : [],
    }), '#1')
    Object.defineProperty(overlay.root, 'offsetWidth', { value: 100 })
    Object.defineProperty(overlay.root, 'offsetHeight', { value: 100 })
    Object.defineProperty(overlay.labelEl!, 'offsetWidth', { value: 40 })
    applyShapeLabelTransforms(overlay, 45)
    const { left, top } = overlay.badgeEl!.style
    return { badge: [left, top], label: [overlay.labelEl!.style.left, overlay.labelEl!.style.top] }
  }

  it('keeps a turned line\'s label and badge at the line, not its turned box', () => {
    // The line runs from -70.71 to 70.71 px across the screen, at the centre's height.
    expect(turned('line')).toEqual({ badge: ['-74.71px', '-4px'], label: ['0px', '-4px'] })
    // A rectangle fills its box: it goes by the turned box, as before.
    expect(turned('rect')).toEqual({ badge: ['-74.71px', '-74.71px'], label: ['0px', '-74.71px'] })
  })

  // The same, with a wide label in the middle of the shape.
  function centred(kind: 'line' | 'rect') {
    const overlay = createShapeOverlay(normalizeShape({
      id: 's', kind, x: 0, y: 0, w: 100, h: 100, label: 'Invasion front', label_position: 'center',
      points: kind === 'line' ? [{ x: 0, y: 100 }, { x: 100, y: 0 }] : [],
    }), '#1')
    Object.defineProperty(overlay.root, 'offsetWidth', { value: 100 })
    Object.defineProperty(overlay.root, 'offsetHeight', { value: 100 })
    Object.defineProperty(overlay.labelEl!, 'offsetWidth', { value: 200 })
    Object.defineProperty(overlay.labelEl!, 'offsetHeight', { value: 16 })
    applyShapeLabelTransforms(overlay, 45)
    return [overlay.badgeEl!.style.left, overlay.badgeEl!.style.top]
  }

  it('keeps the badge off a label across a thin shape', () => {
    // Level on screen, the line's middle label reaches the badge's line: the
    // badge goes left of it.
    expect(centred('line')).toEqual(['-104px', '-4px'])
    // Inside a tall shape the label is well below the badge.
    expect(centred('rect')).toEqual(['-74.71px', '-74.71px'])
  })

  it('places many at once as it places each', () => {
    const make = (kind: 'line' | 'rect', label_position: 'above' | 'center') => {
      const overlay = createShapeOverlay(normalizeShape({
        id: 's', kind, x: 0, y: 0, w: 100, h: 100, label: 'Invasion', label_position,
        points: kind === 'line' ? [{ x: 0, y: 100 }, { x: 100, y: 0 }] : [],
      }), '#1')
      Object.defineProperty(overlay.root, 'offsetWidth', { value: 100 })
      Object.defineProperty(overlay.root, 'offsetHeight', { value: 100, configurable: true })
      Object.defineProperty(overlay.labelEl!, 'offsetWidth', { value: 120 })
      Object.defineProperty(overlay.labelEl!, 'offsetHeight', { value: 16 })
      return overlay
    }
    const kinds = [['line', 'above'], ['rect', 'center'], ['line', 'center'], ['rect', 'above']] as const
    const one = kinds.map(([k, p]) => make(k, p))
    one.forEach((o) => applyShapeLabelTransforms(o, 30))
    const all = kinds.map(([k, p]) => make(k, p))
    // Every size is read before any position is written (one layout, not one each).
    let wroteBeforeRead = false
    for (const o of all) {
      Object.defineProperty(o.root, 'offsetHeight', {
        get: () => {
          if (all.some((x) => x.badgeEl!.style.left !== '')) wroteBeforeRead = true
          return 100
        },
      })
    }
    applyShapeLabelTransformsAll(all, 30)
    expect(wroteBeforeRead).toBe(false)
    const placed = (o: typeof one[number]) => [o.labelRotator!.style.transform, o.labelEl!.style.cssText, o.badgeEl!.style.cssText]
    expect(all.map(placed)).toEqual(one.map(placed))
  })

  it('places a line whose box is too small for its points by the box', () => {
    // Not something the editor stores, but nothing must come out as NaN.
    const overlay = createShapeOverlay(normalizeShape({
      id: 's', kind: 'line', x: 0, y: 0, w: 5e-324, h: 100, label: 'Invasion',
      points: [{ x: 0, y: 0 }, { x: 50, y: 100 }],
    }), '#1')
    expect(overlay.outline).toBeNull()
    Object.defineProperty(overlay.root, 'offsetWidth', { value: 10 })
    Object.defineProperty(overlay.root, 'offsetHeight', { value: 100 })
    applyShapeLabelTransforms(overlay, 30)
    for (const v of [overlay.labelEl!.style.left, overlay.labelEl!.style.top, overlay.badgeEl!.style.left, overlay.badgeEl!.style.top]) {
      expect(v).toMatch(/^-?\d+(\.\d+)?px$/)
    }
  })
})
