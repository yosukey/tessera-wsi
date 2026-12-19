// @vitest-environment jsdom
import React, { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { I18nProvider } from '../../lib/i18n'
import type { EditState } from '../../lib/tourEditHelpers'
import { pin, shape } from '../../test/annotations'
import TourAnnotationList from './TourAnnotationList'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const base: EditState = {
  label: 'Step', description_md: '', rotation_deg: '0', fov_um_w: '100', fov_um_h: '100',
  center_x: '0', center_y: '0', transition_mode: 'smooth',
  pins: [pin('p1', 1_000_000, { label: 'Tumour' }), pin('p2', 1_000_001, { shape: 'arrow', rotation_deg: 90 })],
  shapes_l0: [shape('s1', 0, { label: 'Margin' })],
}

// Holds the editor-owned state the list is controlled by, so the tests see
// it change the way the page would.
function Harness({ initial = base, hasNext = true, onCopyToNext = () => {}, initialOpen = null as string | null }) {
  const [editState, setEditState] = useState(initial)
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [openKey, setOpenKey] = useState<string | null>(initialOpen)
  return (
    <I18nProvider>
      <TourAnnotationList
        editState={editState}
        setEditState={setEditState}
        hasNext={hasNext}
        addingPin={false}
        setAddingPin={() => {}}
        pendingPinShape={null}
        setPendingPinShape={() => {}}
        addingShape={null}
        setAddingShape={() => {}}
        cancelDraft={() => {}}
        selectedKeys={selectedKeys}
        setSelectedKeys={setSelectedKeys}
        openKey={openKey}
        setOpenKey={setOpenKey}
        onCopyToNext={onCopyToNext}
      />
      <output data-testid="counts">{`${editState.pins.length}/${editState.shapes_l0.length}`}</output>
    </I18nProvider>
  )
}

function rows() {
  return within(screen.getByRole('list', { name: 'Annotations' })).getAllByRole('listitem')
}

describe('TourAnnotationList', () => {
  it('shows one compact row per annotation, top of the stack first', () => {
    render(<Harness />)
    const r = rows()
    expect(r).toHaveLength(3)
    expect(r[0].textContent).toContain('#1')
    expect(r[0].textContent).toContain('Arrow')
    expect(r[0].textContent).toContain('90°')
    expect(r[1].textContent).toContain('Tumour')
    expect(r[2].textContent).toContain('Margin')
    // Rows are closed: no details yet.
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('opens one row at a time', () => {
    render(<Harness />)
    const toggles = rows().map((li) => within(li).getAllByRole('button').find((b) => b.hasAttribute('aria-expanded'))!)
    fireEvent.click(toggles[1])
    expect(toggles[1].getAttribute('aria-expanded')).toBe('true')
    expect((screen.getByDisplayValue('Tumour') as HTMLInputElement)).toBeTruthy()
    fireEvent.click(toggles[2])
    expect(toggles[1].getAttribute('aria-expanded')).toBe('false')
    expect(toggles[2].getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByDisplayValue('Tumour')).toBeNull()
    expect(screen.getByDisplayValue('Margin')).toBeTruthy()
  })

  it('shows the details of a row the editor opened (a newly placed annotation)', () => {
    render(<Harness initialOpen="shape:s1" />)
    expect(screen.getByDisplayValue('Margin')).toBeTruthy()
  })

  it('edits a label from the open row', () => {
    render(<Harness initialOpen="pin:p1" />)
    fireEvent.change(screen.getByDisplayValue('Tumour'), { target: { value: 'Nest' } })
    expect(rows()[1].textContent).toContain('Nest')
  })

  it('deletes one row from its ✕ without asking', () => {
    const confirm = vi.spyOn(window, 'confirm')
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete #3' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByTestId('counts').textContent).toBe('2/0')
  })

  it('offers bulk actions for ticked rows', () => {
    const onCopyToNext = vi.fn()
    render(<Harness onCopyToNext={onCopyToNext} />)
    expect(screen.queryByRole('toolbar')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #3' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    const bar = screen.getByRole('toolbar', { name: '2 selected' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Copy to next step' }))
    expect(onCopyToNext).toHaveBeenCalledWith(['pin:p2', 'shape:s1'])
    fireEvent.click(within(bar).getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('asks before deleting several rows, and keeps them when declined', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<Harness />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(confirm).toHaveBeenCalledWith('Delete 2 annotations?')
    expect(screen.getByTestId('counts').textContent).toBe('2/1')
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(screen.getByTestId('counts').textContent).toBe('0/1')
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('disables copying on the last step', () => {
    render(<Harness hasNext={false} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    expect((screen.getByRole('button', { name: 'Copy to next step' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('moves a row up the stack and renumbers', () => {
    render(<Harness initialOpen="shape:s1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Bring to front' }))
    const r = rows()
    expect(r[0].textContent).toContain('Margin')
    expect(r[0].textContent).toContain('#1')
  })

  it('says so when the step has no annotations', () => {
    render(<Harness initial={{ ...base, pins: [], shapes_l0: [] }} />)
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.getByText(/No annotations yet/)).toBeTruthy()
  })
})
