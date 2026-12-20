// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { PIN_COLORS, contrastTextColor, resolvePinColor } from './tourPins'

describe('resolvePinColor', () => {
  it.each(['#abc', '#abcd', '#aabbcc', '#aabbcc80'])('passes the valid CSS hex %s through', (c) => {
    expect(resolvePinColor(c)).toBe(c)
  })

  // 5- and 7-digit values are not CSS colors: the browser would drop the fill.
  it.each(['#abcde', '#aabbccd', '#ab', '#aabbccdd0', 'red"><x>'])('falls back to the palette for %s', (c) => {
    expect(resolvePinColor(c)).toBe(PIN_COLORS.red)
  })
})

describe('contrastTextColor', () => {
  // WCAG 2 contrast ratio of two "#rrggbb" / "#rgb" colours.
  const luminance = (hex: string) => {
    const h = hex.length === 4 ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1)
    const lin = (i: number) => {
      const v = parseInt(h.slice(i, i + 2), 16) / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4)
  }
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }

  it('keeps a badge number readable on every preset colour (4.5:1, as small text needs)', () => {
    for (const [name, bg] of Object.entries(PIN_COLORS)) {
      expect([name, ratio(bg, contrastTextColor(bg)) >= 4.5]).toEqual([name, true])
    }
  })

  it('takes whichever of dark and white reads better', () => {
    expect(contrastTextColor(PIN_COLORS.green)).toBe('#111')
    expect(contrastTextColor(PIN_COLORS.red)).toBe('#111')
    expect(contrastTextColor('#000000')).toBe('#fff')
    expect(contrastTextColor('#1e3a8a')).toBe('#fff')
    expect(contrastTextColor('#ffffff')).toBe('#111')
    // Short and alpha forms are read too; anything else gets white.
    expect(contrastTextColor('#0f0')).toBe('#111')
    expect(contrastTextColor('#ffff0080')).toBe('#111')
    expect(contrastTextColor('red')).toBe('#fff')
  })
})
