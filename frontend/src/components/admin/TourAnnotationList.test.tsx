// @vitest-environment jsdom
import React, { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { I18nProvider } from '../../lib/i18n'
import type { PinShape, ShapeKind } from '../../lib/api'
import type { EditState } from '../../lib/tourEditHelpers'
import { pin, shape } from '../../test/annotations'
import TourAnnotationList from './TourAnnotationList'
import { ColorDraftContext } from './colorDraft'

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
function Harness({
  initial = base, hasNext = true, onCopyToNext = () => {}, initialOpen = null as string | null,
  addingShape = null as ShapeKind | null,
  onHoverKey = undefined as undefined | ((key: string | null) => void),
  // Hold the drawing tools in state (as the viewer hook does: a shape tool
  // drops an armed pin) instead of leaving them fixed.
  liveTools = false,
  lengthEstimated = false,
  // Handed the state's setter, for a change made outside the list.
  outside = undefined as undefined | { set?: React.Dispatch<React.SetStateAction<EditState | null>> },
}) {
  const [state, setEditState] = useState<EditState | null>(initial)
  const editState = state!
  if (outside) outside.set = setEditState
  const [toolPin, setToolPin] = useState(false)
  const [toolPinShape, setToolPinShape] = useState<PinShape | null>(null)
  const [toolShape, setToolShape] = useState<ShapeKind | null>(addingShape)
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [openKey, setOpenKey] = useState<string | null>(initialOpen)
  const [drawIntoGroup, setDrawIntoGroup] = useState<string | null>(null)
  const [movingKeys, setMovingKeys] = useState<readonly string[] | null>(null)
  return (
    <I18nProvider>
      <TourAnnotationList
        editState={editState}
        setEditState={setEditState}
        hasNext={hasNext}
        addingPin={liveTools ? toolPin : false}
        setAddingPin={liveTools ? (on: boolean) => { setToolPin(on); if (on) setToolShape(null) } : () => {}}
        pendingPinShape={liveTools ? toolPinShape : null}
        setPendingPinShape={liveTools ? setToolPinShape : () => {}}
        addingShape={liveTools ? toolShape : addingShape}
        setAddingShape={liveTools ? (k: ShapeKind | null) => { setToolShape(k); if (k) setToolPin(false) } : () => {}}
        cancelDraft={() => {}}
        movingKeys={movingKeys}
        setMovingKeys={(keys) => { setMovingKeys(keys); if (keys) { setToolPin(false); setToolShape(null) } }}
        selectedKeys={selectedKeys}
        setSelectedKeys={setSelectedKeys}
        openKey={openKey}
        setOpenKey={setOpenKey}
        onCopyToNext={onCopyToNext}
        drawIntoGroup={drawIntoGroup}
        setDrawIntoGroup={setDrawIntoGroup}
        pixelSize={{ x: 0.25, y: 0.25 }}
        lengthEstimated={lengthEstimated}
        onHoverKey={onHoverKey}
      />
      <span data-testid="tools">{`${toolPin}/${toolPinShape ?? '-'}/${toolShape ?? '-'}`}</span>
      <span data-testid="moving">{movingKeys?.join(' ') ?? '-'}</span>
      <span data-testid="counts">{`${editState.pins.length}/${editState.shapes_l0.length}`}</span>
      <span data-testid="groups">
        {[...editState.pins, ...editState.shapes_l0].map((a) => `${a.id}=${a.group_id || '-'}`).join(' ')}
      </span>
      <span data-testid="drawInto">{drawIntoGroup ?? ''}</span>
      <span data-testid="points">{JSON.stringify(editState.shapes_l0.map((sh) => sh.points))}</span>
      <span data-testid="colors">
        {[...editState.pins.map((p) => p.color), ...editState.shapes_l0.map((sh) => sh.stroke_color)].join(' ')}
      </span>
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
    expect(screen.queryByText(/Click an annotation on the slide/)).toBeNull()
  })

  it('marks each row with the icon of its kind', () => {
    render(<Harness />)
    const r = rows()
    expect(r[0].textContent).toContain('➤ Arrow')
    expect(r[1].textContent).toContain('◆ Pin')
    expect(r[2].textContent).toContain('▭ Rectangle')
    expect(screen.getByText(/Click an annotation on the slide/)).toBeTruthy()
  })

  it('unticks a row', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #3' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    expect(screen.getByRole('toolbar', { name: '1 selected' })).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: 'Select #3' }) as HTMLInputElement).checked).toBe(true)
  })

  it('deletes a single ticked row from the toolbar without asking', () => {
    const confirm = vi.spyOn(window, 'confirm')
    render(<Harness />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #3' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByTestId('counts').textContent).toBe('2/0')
  })

  it('keeps the open row open when another one is deleted', () => {
    render(<Harness initialOpen="pin:p1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete #3' }))
    expect(screen.getByDisplayValue('Tumour')).toBeTruthy()
  })

  it('cannot send the bottom row further back, nor bring the top one further forward', () => {
    render(<Harness initialOpen="shape:s1" />)
    const disabled = (name: string) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled
    expect([disabled('Send backward'), disabled('Send to back')]).toEqual([true, true])
    expect([disabled('Bring forward'), disabled('Bring to front')]).toEqual([false, false])
    cleanup()
    render(<Harness initialOpen="pin:p2" />)
    expect([disabled('Send backward'), disabled('Send to back')]).toEqual([false, false])
    expect([disabled('Bring forward'), disabled('Bring to front')]).toEqual([true, true])
  })
})

describe('TourAnnotationList drawing tools', () => {
  const tool = (row: 'Markers' | 'Shapes', name: RegExp) =>
    within(screen.getByText(row).parentElement!).getByRole('button', { name })

  it('arms a marker, switches to another, and disarms it when pressed again', () => {
    render(<Harness liveTools />)
    fireEvent.click(tool('Markers', /Circle/))
    expect(screen.getByTestId('tools').textContent).toBe('true/circle/-')
    expect(tool('Markers', /Cancel/).getAttribute('aria-pressed')).toBe('true')
    expect(tool('Markers', /Pin/).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(tool('Markers', /Pin/))
    expect(screen.getByTestId('tools').textContent).toBe('true/pin/-')
    fireEvent.click(tool('Markers', /Cancel/))
    expect(screen.getByTestId('tools').textContent).toBe('false/-/-')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('arms a shape tool, which drops an armed marker, and disarms it when pressed again', () => {
    render(<Harness liveTools />)
    fireEvent.click(tool('Markers', /Arrow/))
    fireEvent.click(tool('Shapes', /Rectangle/))
    expect(screen.getByTestId('tools').textContent).toBe('false/-/rect')
    expect(tool('Shapes', /Cancel/).getAttribute('aria-pressed')).toBe('true')
    expect(tool('Shapes', /Line/).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(tool('Shapes', /Cancel/))
    expect(screen.getByTestId('tools').textContent).toBe('false/-/-')
  })
})

describe('TourAnnotationList details', () => {
  it('offers turning for an arrow only', () => {
    render(<Harness initialOpen="pin:p2" />)
    fireEvent.click(screen.getByRole('button', { name: '+45°' }))
    expect(rows()[0].textContent).toContain('135°')
    cleanup()
    render(<Harness initialOpen="pin:p1" />)
    expect(screen.queryByRole('button', { name: '+45°' })).toBeNull()
  })

  it('shows a custom colour in the colour code box', () => {
    const custom = { ...base, pins: [pin('p1', 1_000_000, { label: 'Tumour', color: '#123456' })] }
    render(<Harness initial={custom} initialOpen="pin:p1" />)
    expect((screen.getByPlaceholderText('#rrggbb') as HTMLInputElement).value).toBe('#123456')
  })

  const line: EditState = {
    ...base,
    pins: [],
    shapes_l0: [shape('l1', 0, {
      kind: 'line', x: 0, y: 0, w: 400, h: 0, points: [{ x: 0, y: 0 }, { x: 400, y: 0 }],
    })],
  }

  it('shows a line\'s length, marked when the pixel size is estimated', () => {
    render(<Harness initial={line} initialOpen="shape:l1" />)
    expect(screen.getByText(/Length: 100 µm/).textContent).not.toContain('estimated')
    expect(screen.queryByRole('checkbox', { name: 'Fill' })).toBeNull()
    cleanup()
    render(<Harness initial={line} initialOpen="shape:l1" lengthEstimated />)
    expect(screen.getByText(/Length: 100 µm/).textContent).toContain('estimated')
  })

  it('offers smoothing for a freehand stroke only, ticked unless turned off', () => {
    const stroke = (smoothing: boolean): EditState => ({
      ...base,
      pins: [],
      shapes_l0: [shape('f1', 0, { kind: 'freehand', smoothing, points: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 2 }] })],
    })
    render(<Harness initial={stroke(false)} initialOpen="shape:f1" />)
    const box = screen.getByRole('checkbox', { name: 'Smooth curve' }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(box.checked).toBe(true)
    cleanup()
    render(<Harness initial={stroke(true)} initialOpen="shape:f1" />)
    expect((screen.getByRole('checkbox', { name: 'Smooth curve' }) as HTMLInputElement).checked).toBe(true)
    cleanup()
    render(<Harness initialOpen="shape:s1" />)
    expect(screen.queryByRole('checkbox', { name: 'Smooth curve' })).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Fill' })).toBeTruthy()
  })
})

// p2 (arrow, top) and s1 (Margin) grouped; p1 between them in z is moved
// below, so the group is the top row.
const grouped: EditState = {
  ...base,
  pins: [pin('p1', 1_000_000, { label: 'Tumour' }), pin('p2', 1_000_001, { shape: 'arrow', group_id: 'g1' })],
  shapes_l0: [shape('s1', 0, { label: 'Margin', group_id: 'g1' })],
}
const GROUP_NAME = 'Margin (Arrow ×1, Rectangle ×1)'

function groupIds() {
  return screen.getByTestId('groups').textContent
}

describe('TourAnnotationList groups', () => {
  it('groups the ticked rows into one row, opened, members numbered under it', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #3' }))
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Group' }))
    // One id for both, the pin in between left out.
    const [p1, p2, s1] = groupIds()!.split(' ')
    expect(p1).toBe('p1=-')
    expect(p2.split('=')[1]).toBe(s1.split('=')[1])
    expect(p2.split('=')[1]).toMatch(/^grp/)
    // The selection is spent; the group is open with its members.
    expect(screen.queryByRole('toolbar')).toBeNull()
    const members = within(screen.getByRole('list', { name: `Members of ${GROUP_NAME}` })).getAllByRole('listitem')
    expect(members.map((li) => li.textContent?.match(/^#\d+-\d+/)?.[0])).toEqual(['#1-1', '#1-2'])
    expect(members[0].textContent).toContain('Arrow')
    expect(members[1].textContent).toContain('Margin')
    expect(screen.getByRole('button', { name: 'Delete #2' })).toBeTruthy()
  })

  it('needs two annotations to make a group', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    expect((screen.getByRole('button', { name: 'Group' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows a group as one row named by its label and what it holds', () => {
    render(<Harness initial={grouped} />)
    const top = within(screen.getByRole('list', { name: 'Annotations' })).getAllByRole('listitem')
    expect(top).toHaveLength(2)
    expect(top[0].textContent).toContain('#1')
    expect(top[0].textContent).toContain(GROUP_NAME)
    expect(top[1].textContent).toContain('Tumour')
    expect(screen.queryByRole('list', { name: `Members of ${GROUP_NAME}` })).toBeNull()
  })

  it('takes a member out, and a group left with one member dissolves', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Take #1-2 out of the group' }))
    expect(groupIds()).toBe('p1=- p2=- s1=-')
    expect(screen.queryByRole('list', { name: `Members of ${GROUP_NAME}` })).toBeNull()
    expect(screen.getByTestId('counts').textContent).toBe('2/1')
  })

  it('ungroups, keeping every member', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Ungroup' }))
    expect(groupIds()).toBe('p1=- p2=- s1=-')
    expect(screen.getByTestId('counts').textContent).toBe('2/1')
  })

  it('stops drawing into a group once it is ungrouped', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    fireEvent.click(screen.getByRole('button', { name: /Draw into this group/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Ungroup' }))
    expect(screen.getByTestId('drawInto').textContent).toBe('')
  })

  it('keeps the group open when a member leaves it, and closes a member\'s own row as it leaves', () => {
    const three: EditState = { ...grouped, pins: grouped.pins.map((p) => ({ ...p, group_id: 'g1' })) }
    const members = () => screen.queryByRole('list', { name: /^Members of / })
    render(<Harness initial={three} initialOpen="group:g1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Take #1-3 out of the group' }))
    expect(groupIds()).toBe('p1=g1 p2=g1 s1=-')
    expect(members()).not.toBeNull()
    cleanup()
    // Members run top of the stack first: p2, p1, s1.
    render(<Harness initial={three} initialOpen="pin:p1" />)
    expect(screen.getByDisplayValue('Tumour')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Take #1-2 out of the group' }))
    expect(groupIds()).toBe('p1=- p2=g1 s1=g1')
    expect(screen.queryByDisplayValue('Tumour')).toBeNull()
  })

  it('asks before deleting a ticked group from the toolbar, as for its members', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<Harness initial={grouped} />)
    // One row ticked, but it stands for two annotations.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(confirm).toHaveBeenCalledWith('Delete 2 annotations?')
    expect(screen.getByTestId('counts').textContent).toBe('2/1')
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(screen.getByTestId('counts').textContent).toBe('1/0')
  })

  it('asks before deleting a whole group', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<Harness initial={grouped} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete #1' }))
    expect(confirm).toHaveBeenCalledWith(`Delete ${GROUP_NAME} and its 2 annotations?`)
    expect(screen.getByTestId('counts').textContent).toBe('2/1')
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Delete #1' }))
    expect(screen.getByTestId('counts').textContent).toBe('1/0')
  })

  it('recolors every member at once', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Green' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ungroup' }))
    // The members now show their own colour controls one by one.
    fireEvent.click(screen.getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('Margin'))!)
    expect(screen.getByRole('button', { name: 'Green' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('shows no colour for a group in mixed colours, and gives every member one typed there', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    // Members in red and blue: no swatch is pressed, and the box is empty.
    expect(screen.getByTestId('colors').textContent).toBe('red red blue')
    const box = screen.getAllByRole('textbox', { name: 'Pick a custom color for all members' })[0] as HTMLInputElement
    expect(box.value).toBe('')
    expect(screen.getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.focus(box)
    fireEvent.blur(box)
    expect(screen.getByTestId('colors').textContent).toBe('red red blue')
    // Typed and then undone: still nothing to apply.
    fireEvent.change(box, { target: { value: '#1' } })
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.blur(box)
    expect(screen.getByTestId('colors').textContent).toBe('red red blue')
    // Even the first member's colour is given to all, once typed.
    fireEvent.change(box, { target: { value: '#ef4444' } })
    fireEvent.blur(box)
    expect(screen.getByTestId('colors').textContent).toBe('red #ef4444 #ef4444')
    expect(box.value).toBe('#ef4444')
  })

  it('shows a group in mixed colours as no one colour on its picker, and applies any picked there', () => {
    const { container } = render(<Harness initial={grouped} initialOpen="group:g1" />)
    const picker = container.querySelector('input[type="color"]') as HTMLInputElement
    expect(picker.getAttribute('aria-label')).toBe('Pick a custom color for all members')
    // Neither member's colour (red, blue), under a face of several.
    expect(['#ef4444', '#3b82f6']).not.toContain(picker.value)
    expect(picker.parentElement!.querySelector('[data-mixed-colors]')).not.toBeNull()
    expect(picker.title).toBe('Pick a custom color for all members (Members are in different colors)')
    const hint = () => {
      const id = picker.getAttribute('aria-describedby')
      return id ? document.getElementById(id)?.textContent : null
    }
    expect(hint()).toBe('Members are in different colors')
    const box = screen.getAllByRole('textbox', { name: 'Pick a custom color for all members' })[0]
    expect(box.getAttribute('aria-describedby')).toBe(picker.getAttribute('aria-describedby'))
    // Red, the first member's own, is given to all once picked.
    fireEvent.change(picker, { target: { value: '#ef4444' } })
    expect(screen.getByTestId('colors').textContent).toBe('red #ef4444 #ef4444')
    expect(picker.value).toBe('#ef4444')
    expect(picker.parentElement!.querySelector('[data-mixed-colors]')).toBeNull()
    expect(picker.title).toBe('Pick a custom color for all members')
    expect(hint()).toBeNull()
  })

  it('shows a colour code typed for a mixed group on its picker, without the many-coloured face', () => {
    const { container } = render(<Harness initial={grouped} initialOpen="group:g1" />)
    const picker = container.querySelector('input[type="color"]') as HTMLInputElement
    const box = screen.getAllByRole('textbox', { name: 'Pick a custom color for all members' })[0]
    fireEvent.change(box, { target: { value: '#123456' } })
    expect(picker.value).toBe('#123456')
    expect(picker.parentElement!.querySelector('[data-mixed-colors]')).toBeNull()
    // Still mixed until it is applied.
    expect(screen.getByTestId('colors').textContent).toBe('red red blue')
  })

  it('gives a single-colour annotation its own colour on the picker, with no mixed face', () => {
    const { container } = render(<Harness initial={grouped} initialOpen="pin:p1" />)
    const picker = container.querySelector('input[type="color"]') as HTMLInputElement
    expect(picker.value).toBe('#ef4444')
    expect(picker.parentElement!.querySelector('[data-mixed-colors]')).toBeNull()
    expect(picker.getAttribute('aria-describedby')).toBeNull()
    expect(picker.title).toBe(picker.getAttribute('aria-label'))
  })

  it('leaves a colour alone when the one shown is typed over it again', () => {
    // A red pin and a shape in red's hex: one colour, shown by its name.
    const same = { ...grouped, shapes_l0: [shape('s1', 0, { label: 'Margin', group_id: 'g1', stroke_color: '#ef4444' })] }
    render(<Harness initial={same} initialOpen="group:g1" />)
    const box = screen.getAllByRole('textbox', { name: 'Pick a custom color for all members' })[0] as HTMLInputElement
    expect(box.value).toBe('#ef4444')
    expect(screen.getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(box, { target: { value: '#ef444' } })
    fireEvent.change(box, { target: { value: '#ef4444' } })
    fireEvent.blur(box)
    expect(screen.getByTestId('colors').textContent).toBe('red red #ef4444')
    // A different one is applied.
    fireEvent.change(box, { target: { value: '#123456' } })
    fireEvent.blur(box)
    expect(screen.getByTestId('colors').textContent).toBe('red #123456 #123456')
  })

  it('applies a colour code on Enter', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    const box = screen.getAllByRole('textbox', { name: 'Pick a custom color for all members' })[0] as HTMLInputElement
    fireEvent.change(box, { target: { value: '#12345' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByTestId('colors').textContent).toBe('red red blue')
    fireEvent.change(box, { target: { value: '#123456' } })
    fireEvent.keyDown(box, { key: 'a' })
    // Enter that only confirms an input method's text applies nothing yet,
    // however the browser marks it.
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(screen.getByTestId('colors').textContent).toBe('red red blue')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByTestId('colors').textContent).toBe('red #123456 #123456')
  })

  it('arms "draw into this group" and shows it until done', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    const drawInto = screen.getByRole('button', { name: /Draw into this group/ })
    fireEvent.click(drawInto)
    expect(drawInto.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('drawInto').textContent).toBe('g1')
    expect(screen.getByRole('status').textContent).toContain(`New annotations join ${GROUP_NAME}`)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByTestId('drawInto').textContent).toBe('')
  })

  it('copies one member on its own, and the whole group from its row', () => {
    const onCopyToNext = vi.fn()
    render(<Harness initial={grouped} initialOpen="shape:s1" onCopyToNext={onCopyToNext} />)
    const copies = screen.getAllByRole('button', { name: 'Copy to next step' })
    expect(copies).toHaveLength(2)
    fireEvent.click(copies[1])
    expect(onCopyToNext).toHaveBeenLastCalledWith(['shape:s1'])
    fireEvent.click(copies[0])
    expect(onCopyToNext).toHaveBeenLastCalledWith(['group:g1'])
  })
})

describe('TourAnnotationList lines and brackets', () => {
  // A 400 px spine top → bottom ("["), arms 10 % of it; 0.25 µm/px.
  const bracket: EditState = {
    ...base,
    pins: [],
    shapes_l0: [shape('b1', 0, {
      kind: 'bracket', x: 0, y: 0, w: 40, h: 400,
      points: [{ x: 40, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 400 }, { x: 40, y: 400 }],
    })],
  }

  it('shows the drawing hint for the line tool', () => {
    render(<Harness addingShape="line" />)
    expect(screen.getByRole('status').textContent).toContain('draw a line')
  })

  it('shows a bracket\'s length in µm, with no fill option', () => {
    render(<Harness initial={bracket} initialOpen="shape:b1" />)
    expect(screen.getByText(/Length: 100 µm/)).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Fill' })).toBeNull()
  })

  it('sets the arm length and flips the arms', () => {
    render(<Harness initial={bracket} initialOpen="shape:b1" />)
    const arm = screen.getByRole('slider', { name: /Arm length/ }) as HTMLInputElement
    expect(arm.value).toBe('10')
    fireEvent.change(arm, { target: { value: '25' } })
    expect(JSON.parse(screen.getByTestId('points').textContent!)[0]).toEqual([
      { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 400 }, { x: 100, y: 400 },
    ])
    fireEvent.click(screen.getByRole('button', { name: /Flip/ }))
    const flipped = JSON.parse(screen.getByTestId('points').textContent!)[0]
    expect(flipped[0]).toEqual({ x: -100, y: 0 })
    expect(flipped[3]).toEqual({ x: -100, y: 400 })
    // The arm length holds across a flip.
    expect((screen.getByRole('slider', { name: /Arm length/ }) as HTMLInputElement).value).toBe('25')
  })
})

describe('TourAnnotationList and the canvas', () => {
  it('reports the row under the pointer, a member within its group', () => {
    const onHoverKey = vi.fn()
    render(<Harness initial={grouped} initialOpen="group:g1" onHoverKey={onHoverKey} />)
    const groupRow = screen.getByRole('list', { name: 'Annotations' }).children[0] as HTMLElement
    fireEvent.mouseEnter(groupRow)
    expect(onHoverKey).toHaveBeenLastCalledWith('group:g1')
    const member = within(screen.getByRole('list', { name: `Members of ${GROUP_NAME}` })).getAllByRole('listitem')[1]
    // Moving between the group's own line and a member's (React tells enter
    // from leave by the mouseout of the element left).
    const groupLine = groupRow.firstElementChild!
    fireEvent.mouseOut(groupLine, { relatedTarget: member })
    expect(onHoverKey).toHaveBeenLastCalledWith('shape:s1')
    fireEvent.mouseOut(member, { relatedTarget: groupLine })
    expect(onHoverKey).toHaveBeenLastCalledWith('group:g1')
    fireEvent.mouseLeave(groupRow)
    expect(onHoverKey).toHaveBeenLastCalledWith(null)
  })

  it('lets go of the hover when the list goes away', () => {
    const onHoverKey = vi.fn()
    const view = render(<Harness onHoverKey={onHoverKey} />)
    fireEvent.mouseEnter(rows()[0])
    view.unmount()
    expect(onHoverKey).toHaveBeenLastCalledWith(null)
  })

  it('brings the row opened from elsewhere into view', () => {
    const scrolled: Element[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
    try {
      render(<Harness initialOpen="shape:s1" />)
      expect(scrolled).toHaveLength(1)
      expect(scrolled[0].textContent).toContain('Margin')
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })
})

describe('TourAnnotationList colour codes not yet applied', () => {
  // What the boxes report to the editor (see ColorDraftContext).
  function reported(ui: React.ReactElement) {
    const calls: boolean[] = []
    render(<ColorDraftContext.Provider value={(_box, pending) => { calls.push(pending) }}>{ui}</ColorDraftContext.Provider>)
    return calls
  }

  it('reports nothing pending when a preset changes the colour shown, and a typed code until it applies', () => {
    const calls = reported(<Harness initialOpen="pin:p1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Blue' }))
    fireEvent.click(screen.getByRole('button', { name: 'Red' }))
    expect(screen.getByTestId('colors').textContent).toBe('red red blue')
    expect(calls).toEqual([])
    const box = screen.getByRole('textbox', { name: 'Pick a custom color' })
    fireEvent.change(box, { target: { value: '#123456' } })
    expect(calls).toEqual([true])
    fireEvent.blur(box)
    expect(calls).toEqual([true, false])
    expect(screen.getByTestId('colors').textContent).toBe('#123456 red blue')
  })

  it('shows a stored colour the canvas cannot draw as the red it is drawn in, and applies the code meant', () => {
    // Spaces round it: the canvas and the badge draw the default red.
    const spaced = { ...base, pins: [pin('p1', 1_000_000, { label: 'Tumour', color: ' #12ab34 ' }), base.pins[1]] }
    const calls = reported(<Harness initial={spaced} initialOpen="pin:p1" />)
    const box = screen.getByRole('textbox', { name: 'Pick a custom color' }) as HTMLInputElement
    const picker = screen.getByLabelText('Pick a custom color', { selector: 'input[type="color"]' }) as HTMLInputElement
    expect(box.value).toBe('#ef4444')
    expect(picker.value).toBe('#ef4444')
    // Passing through the box changes nothing and reports nothing.
    fireEvent.focus(box)
    fireEvent.blur(box)
    expect(calls).toEqual([])
    expect(screen.getByTestId('colors').textContent).toBe(' #12ab34  red blue')
    // The code it was meant to be is a change, and applies.
    fireEvent.change(box, { target: { value: '#12ab34' } })
    expect(calls).toEqual([true])
    fireEvent.blur(box)
    expect(calls).toEqual([true, false])
    expect(screen.getByTestId('colors').textContent).toBe('#12ab34 red blue')
  })
})

describe('TourAnnotationList Move buttons', () => {
  const grouped: EditState = {
    ...base,
    pins: [pin('p1', 1_000_000, { label: 'Tumour' })],
    shapes_l0: [shape('s1', 0, { group_id: 'g1', label: 'Margin' }), shape('s2', 1, { group_id: 'g1' })],
  }
  const button = (name: string) => screen.getByRole('button', { name })
  // The Move buttons that are on (a pressed colour swatch is not one).
  const pressed = () => screen.queryAllByRole('button', { pressed: true, name: /^Move/ })
    .map((b) => b.getAttribute('aria-label') ?? b.textContent)
  const moving = () => screen.getByTestId('moving').textContent
  const hint = () => screen.queryByText(/Drag anywhere on the slide/)

  it('arms one row at a time, without opening it, and says what to do on that row', () => {
    render(<Harness />)
    expect(hint()).toBeNull()
    fireEvent.click(button('Move #3'))
    expect(moving()).toBe('shape:s1')
    expect(pressed()).toEqual(['Move #3'])
    expect(rows()[2].contains(hint())).toBe(true)
    expect(screen.queryByRole('textbox')).toBeNull()
    // Another row's takes over; the same one again calls it off.
    fireEvent.click(button('Move #1'))
    expect(moving()).toBe('pin:p2')
    expect(pressed()).toEqual(['Move #1'])
    fireEvent.click(button('Move #1'))
    expect(moving()).toBe('-')
    expect(hint()).toBeNull()
  })

  it('moves a group from its row, and one member from the member\'s', () => {
    render(<Harness initial={grouped} initialOpen="group:g1" />)
    fireEvent.click(button('Move #2'))
    expect(moving()).toBe('group:g1')
    expect(pressed()).toEqual(['Move #2'])
    fireEvent.click(button('Move #2-2'))
    expect(moving()).toBe('shape:s1')
    expect(pressed()).toEqual(['Move #2-2'])
  })

  it('moves the ticked rows together from the toolbar', () => {
    render(<Harness initial={grouped} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #2' }))
    const bar = screen.getByRole('toolbar')
    fireEvent.click(within(bar).getByRole('button', { name: 'Move' }))
    expect(moving()).toBe('pin:p1 group:g1')
    expect(pressed()).toEqual(['Move'])
    expect(bar.contains(hint())).toBe(true)
    // A row no longer among them: the mode is over, and starts over with the rest.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #1' }))
    expect(moving()).toBe('-')
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: 'Move' }))
    expect(moving()).toBe('group:g1')
  })

  it('ends the mode when no button shows it on any more', () => {
    const three: EditState = { ...grouped, pins: [...grouped.pins, pin('p2', 1_000_001), pin('p3', 1_000_002)] }
    const tick = (n: number) => fireEvent.click(screen.getByRole('checkbox', { name: `Select #${n}` }))
    const bar = (name: string) => fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name }))
    const cases: Record<string, () => void> = {
      cleared: () => bar('Clear selection'),
      'another ticked': () => tick(3),
      grouped: () => bar('Group'),
    }
    for (const [name, change] of Object.entries(cases)) {
      const { unmount } = render(<Harness initial={three} />)
      tick(1); tick(2); bar('Move')
      expect(moving(), name).toBe('pin:p3 pin:p2')
      change()
      expect(moving(), name).toBe('-')
      unmount()
    }
    // A member's, as its group closes; not a row's own as another row opens.
    render(<Harness initial={three} initialOpen="group:g1" />)
    const openRow = (key: string) => fireEvent.click(rows().find((r) => r.dataset.annotationKey === key)!.querySelector('[aria-expanded]')!)
    fireEvent.click(button('Move #4-1'))
    expect(moving()).toBe('shape:s2')
    openRow('pin:p1')
    expect(moving()).toBe('-')
    fireEvent.click(button('Move #1'))
    openRow('pin:p2')
    expect(moving()).toBe('pin:p3')
  })

  it('ends the mode as the list is folded away', () => {
    const setMovingKeys = vi.fn()
    const props = {
      editState: grouped, setEditState: () => {}, hasNext: false, addingPin: false, setAddingPin: () => {},
      pendingPinShape: null, setPendingPinShape: () => {}, addingShape: null, setAddingShape: () => {}, cancelDraft: () => {},
      movingKeys: ['pin:p1'], setMovingKeys, selectedKeys: [], setSelectedKeys: () => {}, openKey: null, setOpenKey: () => {},
      onCopyToNext: () => {}, drawIntoGroup: null, setDrawIntoGroup: () => {}, pixelSize: { x: 0.25, y: 0.25 }, lengthEstimated: false,
    }
    const { unmount } = render(<I18nProvider><TourAnnotationList {...props} /></I18nProvider>)
    expect(setMovingKeys).not.toHaveBeenCalled()
    unmount()
    expect(setMovingKeys.mock.calls).toEqual([[null]])
  })

  it('applies a colour typed before a drag to the annotation as the drag left it', () => {
    const outside: { set?: React.Dispatch<React.SetStateAction<EditState | null>> } = {}
    render(<Harness initial={grouped} initialOpen="pin:p1" outside={outside} />)
    const box = screen.getByPlaceholderText('#rrggbb')
    fireEvent.change(box, { target: { value: '#00ff00' } })
    // One event ends the drag and takes the focus from the box.
    act(() => {
      outside.set!((s) => s && { ...s, pins: s.pins.map((p) => ({ ...p, x: 777 })) })
      fireEvent.blur(box)
    })
    let state: EditState | null = null
    act(() => { outside.set!((s) => { state = s; return s }) })
    expect(state!.pins[0]).toMatchObject({ x: 777, color: '#00ff00' })
  })

  it('drops an armed pin tool, with its marker choice', () => {
    render(<Harness liveTools />)
    fireEvent.click(screen.getByRole('button', { name: '➤ Arrow' }))
    expect(screen.getByTestId('tools').textContent).toBe('true/arrow/-')
    fireEvent.click(button('Move #1'))
    expect(screen.getByTestId('tools').textContent).toBe('false/-/-')
  })
})
