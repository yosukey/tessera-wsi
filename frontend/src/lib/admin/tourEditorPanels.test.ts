// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { STORAGE_KEYS } from '../storageKeys'
import { isPanelCollapsed, setPanelCollapsed } from './tourEditorPanels'

afterEach(() => localStorage.clear())

describe('tour editor panels', () => {
  it('are open until folded', () => {
    expect(isPanelCollapsed('assets')).toBe(false)
  })

  it('remember each panel on its own', () => {
    setPanelCollapsed('assets', true)
    setPanelCollapsed('description', true)
    setPanelCollapsed('assets', false)
    expect(isPanelCollapsed('assets')).toBe(false)
    expect(isPanelCollapsed('description')).toBe(true)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.tourEditorCollapsed)!)).toEqual({ description: true })
  })

  it('ignore a corrupt stored value', () => {
    localStorage.setItem(STORAGE_KEYS.tourEditorCollapsed, '{oops')
    expect(isPanelCollapsed('annotations')).toBe(false)
    localStorage.setItem(STORAGE_KEYS.tourEditorCollapsed, '[true]')
    expect(isPanelCollapsed('annotations')).toBe(false)
    setPanelCollapsed('annotations', true)
    expect(isPanelCollapsed('annotations')).toBe(true)
  })
})
