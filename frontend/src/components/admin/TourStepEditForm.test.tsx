// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { I18nProvider } from '../../lib/i18n'
import type { EditState } from '../../lib/tourEditHelpers'
import TourStepEditForm from './TourStepEditForm'

afterEach(cleanup)

const editState: EditState = {
  label: 'my unsaved label', description_md: '', rotation_deg: '0', fov_um_w: '100', fov_um_h: '100',
  center_x: '0', center_y: '0', pins: [], shapes_l0: [], transition_mode: 'smooth',
}

function renderForm(props: Partial<React.ComponentProps<typeof TourStepEditForm>> = {}) {
  render(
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
        selectedKeys={[]}
        setSelectedKeys={() => {}}
        openKey={null}
        setOpenKey={() => {}}
        onCopyToNext={() => {}}
        onApplyCurrentView={() => {}}
        fovEstimated={false}
        {...props}
      />
    </I18nProvider>,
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
        pins: [{ id: 'p1', x: 1, y: 1, shape: 'pin', color: 'red', rotation_deg: 0, label: '', z: 1_000_000 }],
      },
    })
    expect(screen.getByText('Annotations (1)')).toBeTruthy()
  })
})
