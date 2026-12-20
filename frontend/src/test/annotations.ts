import type { PinItem, Shape } from '../lib/api'

// Minimal tour annotations for tests; pass only what a test is about.
export function pin(id: string, z = 1_000_000, extra: Partial<PinItem> = {}): PinItem {
  return { id, x: 0, y: 0, shape: 'pin', color: 'red', rotation_deg: 0, label: '', z, group_id: '', ...extra }
}

export function shape(id: string, z = 0, extra: Partial<Shape> = {}): Shape {
  return {
    id, kind: 'rect', x: 0, y: 0, w: 10, h: 10, stroke_color: 'blue', fill_enabled: false, fill_opacity: 0.2,
    points: [], smoothing: true, label: '', label_position: 'above', z, group_id: '', ...extra,
  }
}
