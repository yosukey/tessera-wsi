import { describe, expect, it } from 'vitest'
import {
  BRACKET_ARM_DEFAULT,
  bracketArmRatio,
  bracketPoints,
  clampArmRatio,
  flipBracket,
  snapTo45,
  spineLength,
  spineLengthUm,
  withArmRatio,
} from './tourBracket'

const close = (pts: { x: number; y: number }[]) => pts.map((p) => ({ x: Math.round(p.x * 1e6) / 1e6, y: Math.round(p.y * 1e6) / 1e6 }))

describe('bracketPoints', () => {
  it('draws "[" for a drag down the screen', () => {
    expect(close(bracketPoints({ x: 0, y: 0 }, { x: 0, y: 100 }))).toEqual([
      { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }, { x: 10, y: 100 },
    ])
  })

  it('draws "]" for a drag up the screen', () => {
    expect(close(bracketPoints({ x: 0, y: 100 }, { x: 0, y: 0 }))).toEqual([
      { x: -10, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 }, { x: -10, y: 0 },
    ])
  })

  it('puts the arms above a left-to-right spine', () => {
    expect(close(bracketPoints({ x: 0, y: 0 }, { x: 200, y: 0 }, 0.25))).toEqual([
      { x: 0, y: -50 }, { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: -50 },
    ])
  })

  it('keeps the arm length within its range', () => {
    expect(clampArmRatio(0.01)).toBe(0.05)
    expect(clampArmRatio(0.9)).toBe(0.5)
    expect(clampArmRatio(Number.NaN)).toBe(BRACKET_ARM_DEFAULT)
  })
})

describe('snapTo45', () => {
  it('snaps to the nearest 45° and keeps the length', () => {
    const flat = snapTo45({ x: 0, y: 0 }, { x: 100, y: 8 })
    expect(flat.y).toBe(0)
    expect(flat.x).toBeCloseTo(Math.hypot(100, 8), 6)
    const diag = snapTo45({ x: 0, y: 0 }, { x: 90, y: 100 })
    expect(diag.x).toBeCloseTo(diag.y, 6)
    expect(Math.hypot(diag.x, diag.y)).toBeCloseTo(Math.hypot(90, 100), 6)
    expect(snapTo45({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({ x: 5, y: 5 })
  })

  it('snaps to 45° on screen when the viewer is turned', () => {
    // Turned 30° clockwise, a slide direction of -30° shows level on screen.
    const deg = (p: { x: number; y: number }) => (Math.atan2(p.y, p.x) * 180) / Math.PI
    const near = { x: 100 * Math.cos(-0.45), y: 100 * Math.sin(-0.45) } // about -26°
    const out = snapTo45({ x: 0, y: 0 }, near, 30)
    expect(deg(out)).toBeCloseTo(-30, 6)
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(100, 6)
    // At 90° the slide's axes still line up with the screen's.
    expect(snapTo45({ x: 0, y: 0 }, { x: 100, y: 8 }, 90)).toEqual({ x: Math.round(Math.hypot(100, 8) * 1e9) / 1e9, y: 0 })
  })
})

describe('stored brackets', () => {
  const b = bracketPoints({ x: 0, y: 0 }, { x: 0, y: 100 }, 0.2)

  it('read back their spine and arm length', () => {
    expect(spineLength(b)).toBe(100)
    expect(bracketArmRatio(b)).toBeCloseTo(0.2, 9)
    // Not a bracket, or one with no spine: the default arm.
    expect(bracketArmRatio([{ x: 0, y: 0 }, { x: 0, y: 100 }])).toBe(BRACKET_ARM_DEFAULT)
    expect(bracketArmRatio([{ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }])).toBe(BRACKET_ARM_DEFAULT)
    expect(spineLength([{ x: 0, y: 0 }, { x: 3, y: 4 }])).toBe(5)
    // Measured with each axis's pixel size.
    expect(spineLengthUm(b, { x: 0.25, y: 0.5 })).toBe(50)
    expect(spineLengthUm([{ x: 0, y: 0 }, { x: 4, y: 0 }], { x: 0.25, y: 0.5 })).toBe(1)
  })

  it('flip their arms across the spine and back', () => {
    const f = flipBracket(b)
    expect(close(f)).toEqual([{ x: -20, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }, { x: -20, y: 100 }])
    expect(close(flipBracket(f))).toEqual(close(b))
  })

  it('change their arm length on the side the arms are on', () => {
    expect(close(withArmRatio(b, 0.4))[0]).toEqual({ x: 40, y: 0 })
    expect(close(withArmRatio(flipBracket(b), 0.4))[0]).toEqual({ x: -40, y: 0 })
    expect(bracketArmRatio(withArmRatio(b, 0.9))).toBeCloseTo(0.5, 9)
  })
})
