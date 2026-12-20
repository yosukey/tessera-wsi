import { useCallback, useState } from 'react'
import { STORAGE_KEYS } from '../storageKeys'
import { safeGetItem, safeSetItem } from '../safeStorage'

// The tour editor's foldable panels. Each remembers, in this browser, whether
// the author folded it, so a long description or a big asset list that one
// author keeps out of the way stays out of the way on the next visit.
export type TourEditorPanel = 'annotations' | 'description' | 'assets'

function readAll(): Partial<Record<TourEditorPanel, boolean>> {
  const raw = safeGetItem(STORAGE_KEYS.tourEditorCollapsed)
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Partial<Record<TourEditorPanel, boolean>>)
      : {}
  } catch {
    return {}
  }
}

export function isPanelCollapsed(panel: TourEditorPanel): boolean {
  return readAll()[panel] === true
}

// Read-modify-write, so panels kept by different components don't overwrite
// each other's choice.
export function setPanelCollapsed(panel: TourEditorPanel, collapsed: boolean): void {
  const all = readAll()
  if (collapsed) all[panel] = true
  else delete all[panel]
  safeSetItem(STORAGE_KEYS.tourEditorCollapsed, JSON.stringify(all))
}

// [collapsed, toggle] for one panel; open unless the author folded it.
export function useCollapsedPanel(panel: TourEditorPanel): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => isPanelCollapsed(panel))
  const toggle = useCallback(() => {
    setCollapsed((prev) => {
      setPanelCollapsed(panel, !prev)
      return !prev
    })
  }, [panel])
  return [collapsed, toggle]
}
