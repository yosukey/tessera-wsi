// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from '../../lib/i18n'
import type { EditState } from '../../lib/tourEditHelpers'
import TourStepEditForm from './TourStepEditForm'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const editState: EditState = {
  label: 'my unsaved label', description_md: '', rotation_deg: '0', fov_um_w: '100', fov_um_h: '100',
  center_x: '0', center_y: '0', pins: [], shapes_l0: [], transition_mode: 'smooth',
}

function renderForm(props: Partial<React.ComponentProps<typeof TourStepEditForm>> = {}) {
  return render(formElement(props))
}

function formElement(props: Partial<React.ComponentProps<typeof TourStepEditForm>> = {}) {
  return (
    <I18nProvider>
      <TourStepEditForm
        editState={editState}
        setEditState={() => {}}
        hasNext
        addingPin={false}
        setAddingPin={() => {}}
        pendingPinShape={null}
        setPendingPinShape={() => {}}
        addingShape={null}
        setAddingShape={() => {}}
        cancelDraft={() => {}}
        movingKeys={null}
        setMovingKeys={() => {}}
        selectedKeys={[]}
        setSelectedKeys={() => {}}
        openKey={null}
        setOpenKey={() => {}}
        onCopyToNext={() => {}}
        onApplyCurrentView={() => {}}
        fovEstimated={false}
        drawIntoGroup={null}
        setDrawIntoGroup={() => {}}
        pixelSize={{ x: 0.25, y: 0.25 }}
        lengthEstimated={false}
        {...props}
      />
    </I18nProvider>
  )
}

describe('TourStepEditForm label', () => {
  it('is marked required and not flagged while it holds text', () => {
    renderForm()
    const input = screen.getByRole('textbox', { name: 'Label' }) as HTMLInputElement
    expect(input.required).toBe(true)
    expect(input.getAttribute('aria-invalid')).toBe('false')
    expect(screen.queryByText('A label is required.')).toBeNull()
  })

  it('flags a blank label as soon as the editor shows it', () => {
    renderForm({ editState: { ...editState, label: '   ' } })
    const input = screen.getByRole('textbox', { name: 'Label' })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    const hint = screen.getByText('A label is required.')
    expect(input.getAttribute('aria-describedby')).toBe(hint.id)
  })

  it('hands the label field to the editor so its save bar can bring it into view', () => {
    const ref = React.createRef<HTMLInputElement>()
    renderForm({ labelInputRef: ref })
    expect(ref.current).toBe(screen.getByRole('textbox', { name: 'Label' }))
  })
})

describe('TourStepEditForm actions', () => {
  it('keeps Save and Cancel out of the form (they live in the save bar)', () => {
    renderForm()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('counts the annotations in the section title', () => {
    renderForm({
      editState: {
        ...editState,
        pins: [{ id: 'p1', x: 1, y: 1, shape: 'pin', color: 'red', rotation_deg: 0, label: '', z: 1_000_000, group_id: '' }],
      },
    })
    expect(screen.getByText('Annotations (1)')).toBeTruthy()
  })
})

describe('TourStepEditForm view', () => {
  it('sums the view up on one line and keeps the numbers behind a toggle', () => {
    renderForm({ editState: { ...editState, center_x: '1234.6', center_y: '50', fov_um_w: '400', fov_um_h: '300', rotation_deg: '12.34' } })
    expect(screen.getByText('Center (1235, 50) · 400 × 300 µm · 12.3°')).toBeTruthy()
    expect(screen.queryByRole('spinbutton', { name: 'Center X (px)' })).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Edit values ▸' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect((screen.getByRole('spinbutton', { name: 'Center X (px)' }) as HTMLInputElement).value).toBe('1234.6')
  })

  it('marks an estimated field of view', () => {
    renderForm({ fovEstimated: true })
    expect(screen.getByText('(estimated)')).toBeTruthy()
  })

  it('shows a dash for a field that holds no number', () => {
    renderForm({ editState: { ...editState, center_x: '' } })
    expect(screen.getByText(/^Center \(—, 0\)/)).toBeTruthy()
  })
})

describe('TourStepEditForm transition', () => {
  it('is one line, and off on the last step', () => {
    renderForm({ hasNext: false })
    const select = screen.getByRole('combobox', { name: 'Transition to next step' }) as HTMLSelectElement
    expect(select.disabled).toBe(true)
    expect(select.value).toBe('none')
  })
})

describe('TourStepEditForm folding', () => {
  it('folds the description and remembers it', () => {
    renderForm()
    const toggle = screen.getByRole('button', { name: 'Description' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('textarea')).not.toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('textarea')).toBeNull()
    cleanup()
    renderForm()
    expect(screen.getByRole('button', { name: 'Description' }).getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('names the description box by its caption', () => {
    renderForm()
    const box = screen.getByRole('textbox', { name: 'Markdown Editor' })
    expect(box.tagName).toBe('TEXTAREA')
  })

  it('unfolds the annotations when one of them is picked on the canvas', () => {
    const withPin: EditState = {
      ...editState,
      pins: [{ id: 'p1', x: 1, y: 1, shape: 'pin', color: 'red', rotation_deg: 0, label: 'Tumour', z: 1_000_000, group_id: '' }],
    }
    const { rerender } = renderForm({ editState: withPin })
    const toggle = screen.getByRole('button', { name: 'Annotations (1)' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    // A re-render with nothing asked for keeps it folded.
    rerender(formElement({ editState: withPin }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    rerender(formElement({ editState: withPin, openKey: 'pin:p1' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByDisplayValue('Tumour')).toBeTruthy()
    // Folded again by hand, it stays folded for the same row.
    fireEvent.click(toggle)
    rerender(formElement({ editState: withPin, openKey: 'pin:p1' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    // A selection made on the canvas unfolds it too.
    rerender(formElement({ editState: withPin, openKey: 'pin:p1', selectedKeys: ['pin:p1'] }))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('folds the annotations on their own, count still in view', () => {
    renderForm()
    fireEvent.click(screen.getByRole('button', { name: 'Annotations (0)' }))
    expect(screen.queryByText(/No annotations yet/)).toBeNull()
    expect(document.querySelector('textarea')).not.toBeNull()
  })
})

describe('TourStepEditForm annotations', () => {
  it('hands the move mode through to the annotation list', () => {
    const setMovingKeys = vi.fn()
    const pins = [{ id: 'p1', x: 5, y: 5, shape: 'pin' as const, color: 'red', rotation_deg: 0, label: '', z: 0, group_id: '' }]
    renderForm({ editState: { ...editState, pins }, movingKeys: ['pin:p1'], setMovingKeys })
    const move = screen.getByRole('button', { name: 'Move #1', pressed: true })
    fireEvent.click(move)
    expect(setMovingKeys).toHaveBeenCalledWith(null)
  })
})
