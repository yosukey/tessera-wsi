// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from '../../lib/i18n'
import TourEditSaveBar from './TourEditSaveBar'

afterEach(cleanup)

function renderBar(props: Partial<React.ComponentProps<typeof TourEditSaveBar>> = {}) {
  const h = {
    onJump: vi.fn(), onSave: vi.fn(), onCancel: vi.fn(), onReloadConflict: vi.fn(), onOverwriteConflict: vi.fn(),
  }
  render(
    <I18nProvider>
      <TourEditSaveBar stepName="3. Margin" dirty={false} saving={false} conflict={false} {...h} {...props} />
    </I18nProvider>,
  )
  return h
}

describe('TourEditSaveBar', () => {
  it('names the open step and jumps back to it', () => {
    const h = renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'Editing 3. Margin' }))
    expect(h.onJump).toHaveBeenCalledTimes(1)
  })

  it('saves and cancels', () => {
    const h = renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(h.onSave).toHaveBeenCalledTimes(1)
    expect(h.onCancel).toHaveBeenCalledTimes(1)
  })

  it('shows the unsaved chip only while there are changes, and keeps Save enabled either way', () => {
    renderBar()
    expect(screen.queryByText('● Unsaved changes')).toBeNull()
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
    cleanup()
    renderBar({ dirty: true })
    expect(screen.getByText('● Unsaved changes')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('disables Save and Cancel while the save is in flight', () => {
    renderBar({ saving: true, dirty: true })
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('has no conflict banner until a save conflicts', () => {
    renderBar()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offers reload or overwrite after a conflict', () => {
    const h = renderBar({ conflict: true, dirty: true })
    expect(screen.getByRole('alert').textContent).toContain('changed in another window or by another user')
    fireEvent.click(screen.getByRole('button', { name: 'Reload (discard my changes)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite with mine' }))
    expect(h.onReloadConflict).toHaveBeenCalledTimes(1)
    expect(h.onOverwriteConflict).toHaveBeenCalledTimes(1)
    expect(h.onSave).not.toHaveBeenCalled()
  })

  it('disables both ways out of a conflict while a save is in flight', () => {
    renderBar({ conflict: true, saving: true })
    expect((screen.getByRole('button', { name: 'Reload (discard my changes)' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Overwrite with mine' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
