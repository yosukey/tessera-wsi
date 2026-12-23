// @vitest-environment jsdom
import React from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The API module is the editor's only I/O; the OpenSeadragon-backed viewer
// hook and the assets panel are stubbed so the test sees the step list and
// the revision each structural write expects.
const api = vi.hoisted(() => ({
  adminGetTour: vi.fn(),
  adminGetSlide: vi.fn(),
  adminListTourAssets: vi.fn(),
  adminAddStep: vi.fn(),
  adminReorderSteps: vi.fn(),
  adminUpdateStep: vi.fn(),
  adminAppendStepAnnotations: vi.fn(),
  adminUpdateTour: vi.fn(),
  adminDeleteStep: vi.fn(),
  adminDeleteTour: vi.fn(),
  adminListMetadataOptions: vi.fn(),
  isManagerOrAboveFromToken: vi.fn(),
}))
// The viewer's pending pin, settable per test, and the arguments the editor
// last gave the viewer (its canvas callbacks).
const pin = vi.hoisted(() => ({ current: null as null | { x: number; y: number }, set: vi.fn() }))
const moving = vi.hoisted(() => ({ set: vi.fn(), keys: null as string[] | null }))
// The canvas modes the editor left, and whether a drag is under way on it.
const canvas = vi.hoisted(() => ({ addingPin: vi.fn(), addingShape: vi.fn(), dragging: false }))
const viewerArgs = vi.hoisted(() => ({ current: null as null | Record<string, any> }))
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api')
  return { ...actual, ...api }
})
vi.mock('../hooks/useTourViewer', () => {
  const noop = () => {}
  const viewer = {
    viewerDivRef: { current: null },
    scaleBarDivRef: { current: null },
    loadError: null,
    mouseCoords: null,
    get pendingPin() { return pin.current },
    setPendingPin: (...a: unknown[]) => pin.set(...a),
    addingPin: false,
    setAddingPin: (...a: unknown[]) => canvas.addingPin(...a),
    addingShape: null,
    setAddingShape: (...a: unknown[]) => canvas.addingShape(...a),
    get moving() { return moving.keys },
    setMoving: (...a: unknown[]) => moving.set(...a),
    isDragging: () => canvas.dragging,
    cancelDraft: noop,
    jumpToStep: noop,
    rememberAppliedView: noop,
    resetLastAppliedView: noop,
    captureCurrentView: () => ({ centerX: 50, centerY: 50, fovUmW: 100, fovUmH: 100, rot: 0 }),
  }
  return { useTourViewer: (args: Record<string, any>) => { viewerArgs.current = args; return viewer } }
})
const assetsPanel = vi.hoisted(() => ({ current: null as null | Record<string, any> }))
vi.mock('../components/admin/TourAssetsPanel', () => ({
  default: (props: Record<string, any>) => { assetsPanel.current = props; return null },
}))

import { I18nProvider } from '../lib/i18n'
import { ApiCodeError, RateLimitError } from '../lib/api'
import type { Slide, TourDetail, TourStep } from '../lib/api'
import AdminTourEditor from './AdminTourEditor'

function step(id: number, order: number): TourStep {
  return {
    id, order, label: `Step ${id}`, center_x: 10, center_y: 10, fov_um_w: 100, fov_um_h: 100,
    rotation_deg: 0, pins: [], shapes_l0: [], description_md: '', transition_mode: 'smooth', revision: 1,
  }
}

function detail(revision: number, steps: TourStep[]): TourDetail {
  return {
    tour: {
      id: 7, public_id: 't7', slide_public_id: 's1', slide_id: 1, title: 'Tour', description: '',
      is_published: false, unlisted: false, revision,
    },
    steps,
  }
}

const SLIDE = {
  id: 1, public_id: 's1', catalog_id: '', title: 'Slide', thumb_url: '', width: 1000, height: 1000,
  mpp_x: 0.25, mpp_y: 0.25, vendor: '', wsi_filename: 's1.svs', attributes: {}, is_published: false,
} as unknown as Slide

function mount() {
  return render(
    <MemoryRouter initialEntries={['/admin/tours/7']}>
      <I18nProvider>
        <Routes>
          <Route path="/admin/tours/:tourId" element={<AdminTourEditor />} />
        </Routes>
      </I18nProvider>
    </MemoryRouter>,
  )
}

const RELOAD_FAILED = /The change was saved, but reloading the tour failed/
const upButtons = () => screen.getAllByRole('button', { name: '↑' })

beforeEach(() => {
  api.adminGetSlide.mockResolvedValue(SLIDE)
  api.adminListTourAssets.mockResolvedValue({ items: [] })
  api.adminReorderSteps.mockResolvedValue({ ok: true, count: 2, revision: 99 })
  api.isManagerOrAboveFromToken.mockReturnValue(true)
})

afterEach(() => {
  pin.current = null
  viewerArgs.current = null
  canvas.dragging = false
  cleanup()
  vi.resetAllMocks()
})

describe('AdminTourEditor load failure', () => {
  it('offers the load again, and drops the offer once it has worked', async () => {
    api.adminGetTour
      .mockRejectedValueOnce(new Error('tour broke'))
      .mockResolvedValue(detail(5, [step(1, 1)]))
    mount()
    expect(await screen.findByText('tour broke')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('1. Step 1')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull())
    expect(screen.queryByText('tour broke')).toBeNull()
  })
})

describe('AdminTourEditor title input', () => {
  it('leaves the Enter that confirms an IME conversion to the IME', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    const box = screen.getByDisplayValue('Tour')
    fireEvent.change(box, { target: { value: '肝臓' } })
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(api.adminUpdateTour).not.toHaveBeenCalled()
    api.adminUpdateTour.mockReturnValue(new Promise(() => {}))
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(api.adminUpdateTour).toHaveBeenCalledWith(7, { title: '肝臓' }, 5))
  })
})

describe('AdminTourEditor step add / duplicate and the tour revision', () => {
  // The new step reaches the list only through the reload. Until it does, the
  // editor must keep expecting the revision its list was loaded at, so the
  // next structural write is refused with a tour conflict (which resyncs)
  // rather than sending a step order that is missing the new step.
  it('keeps the loaded revision when the reload after a duplicate fails', async () => {
    api.adminGetTour
      .mockResolvedValueOnce(detail(5, [step(1, 1), step(2, 2)]))
      .mockRejectedValue(new RateLimitError())
    api.adminAddStep.mockResolvedValue({ id: 3, revision: 6 })
    mount()
    await screen.findByText('2. Step 2')
    fireEvent.click(screen.getAllByRole('button', { name: 'Duplicate' })[1])
    expect(await screen.findByText(RELOAD_FAILED)).toBeTruthy()
    expect(api.adminAddStep).toHaveBeenCalledWith(7, expect.anything(), 5)

    fireEvent.click(upButtons()[1])
    await waitFor(() => expect(api.adminReorderSteps).toHaveBeenCalledTimes(1))
    expect(api.adminReorderSteps).toHaveBeenCalledWith(7, [2, 1], 5)
  })

  it('keeps the loaded revision when the reload after an added step fails', async () => {
    api.adminGetTour
      .mockResolvedValueOnce(detail(5, [step(1, 1), step(2, 2)]))
      .mockRejectedValue(new RateLimitError())
    api.adminAddStep.mockResolvedValue({ id: 3, revision: 6 })
    mount()
    await screen.findByText('2. Step 2')
    fireEvent.click(screen.getByRole('button', { name: 'Add Step from Current View' }))
    expect(await screen.findByText(RELOAD_FAILED)).toBeTruthy()

    fireEvent.click(upButtons()[1])
    await waitFor(() => expect(api.adminReorderSteps).toHaveBeenCalledTimes(1))
    expect(api.adminReorderSteps).toHaveBeenCalledWith(7, [2, 1], 5)
  })

  it('closes the editor when a reload finds its step deleted elsewhere', async () => {
    api.adminGetTour
      .mockResolvedValueOnce(detail(5, [step(1, 1), step(2, 2)]))
      .mockResolvedValue(detail(7, [step(2, 1), step(3, 2)]))
    api.adminAddStep.mockResolvedValue({ id: 3, revision: 6 })
    mount()
    await screen.findByText('2. Step 2')
    expect(screen.queryByText(/The step you were editing was deleted elsewhere/)).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
    expect(screen.getByRole('textbox', { name: 'Label' })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Duplicate' })[0])
    await screen.findByText('2. Step 3')
    expect(screen.queryByRole('textbox', { name: 'Label' })).toBeNull()
    // Said beside the duplicate's own message, until a step is opened again.
    await screen.findByText(/The step you were editing was deleted elsewhere/)
    expect(screen.getByText('Step duplicated')).toBeTruthy()
    // Nothing is left open: Ctrl+S is the browser's again (once the effects of
    // the close have run), and the steps are shown in full (the open one's
    // neighbours fold to one line).
    await waitFor(() => expect(fireEvent.keyDown(window, { key: 's', ctrlKey: true })).toBe(true))
    expect(api.adminUpdateStep).not.toHaveBeenCalled()
    expect(screen.getAllByText(/^center=/)).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
    expect(screen.queryByText(/The step you were editing was deleted elsewhere/)).toBeNull()
  })

  it('expects the reloaded revision once the reload has brought the new step in', async () => {
    api.adminGetTour
      .mockResolvedValueOnce(detail(5, [step(1, 1), step(2, 2)]))
      .mockResolvedValue(detail(6, [step(1, 1), step(2, 2), step(3, 3)]))
    api.adminAddStep.mockResolvedValue({ id: 3, revision: 6 })
    mount()
    await screen.findByText('2. Step 2')
    fireEvent.click(screen.getAllByRole('button', { name: 'Duplicate' })[1])
    expect(await screen.findByText('Step duplicated')).toBeTruthy()
    expect(screen.getByText('3. Step 3')).toBeTruthy()

    fireEvent.click(upButtons()[2])
    await waitFor(() => expect(api.adminReorderSteps).toHaveBeenCalledTimes(1))
    expect(api.adminReorderSteps).toHaveBeenCalledWith(7, [1, 3, 2], 6)
  })
})

describe('AdminTourEditor duplicate of a step at its point budget', () => {
  it('sends every vertex in the one create request (which the server sizes its form for)', async () => {
    // 50,000 vertices (the per-step budget) in shapes of at most 4096.
    const shapes = Array.from({ length: 13 }, (_, i) => ({
      id: `s${i}`, kind: 'freehand' as const, x: 0, y: 0, w: 10, h: 10,
      stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2, smoothing: true,
      label: '', label_position: 'above' as const, z: i, group_id: '',
      points: Array.from({ length: i < 12 ? 4000 : 2000 }, (_, j) => ({ x: j + 0.123456789, y: i + 0.987654321 })),
    }))
    const big = { ...step(2, 2), shapes_l0: shapes }
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), big]))
    api.adminAddStep.mockResolvedValue({ id: 3, revision: 6 })
    mount()
    await screen.findByText('2. Step 2')
    fireEvent.click(screen.getAllByRole('button', { name: 'Duplicate' })[1])
    await waitFor(() => expect(api.adminAddStep).toHaveBeenCalledTimes(1))
    const sent = JSON.parse(api.adminAddStep.mock.calls[0][1].shapes_l0) as { points: unknown[] }[]
    expect(sent.reduce((n, s) => n + s.points.length, 0)).toBe(50_000)
  })
})

describe('AdminTourEditor annotations kept as stored', () => {
  const stored = (): TourStep => ({
    ...step(1, 1),
    pins: [
      { id: 'p1', x: 5, y: 5, shape: 'circle', color: 'blue', rotation_deg: 0, label: 'Tumour', z: 1_000_000, group_id: 'g1' },
      { id: 'p2', x: 9, y: 9, shape: 'pin', color: '#123456', rotation_deg: 0, label: '', z: 1_000_001, group_id: 'g1' },
    ],
  })

  it('duplicates a step with its pins\' colours and groups', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [stored()]))
    api.adminAddStep.mockResolvedValue({ id: 3, revision: 6 })
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }))
    await waitFor(() => expect(api.adminAddStep).toHaveBeenCalledTimes(1))
    const pins = JSON.parse(api.adminAddStep.mock.calls[0][1].pins) as { color: string; group_id: string }[]
    expect(pins.map((p) => [p.color, p.group_id])).toEqual([['blue', 'g1'], ['#123456', 'g1']])
  })

  it('opens and saves a step with its pins\' colours and groups', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [stored()]))
    api.adminUpdateStep.mockRejectedValue(new Error('offline'))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
    const pins = api.adminUpdateStep.mock.calls[0][2].pins as { color: string; group_id: string }[]
    expect(pins.map((p) => [p.color, p.group_id])).toEqual([['blue', 'g1'], ['#123456', 'g1']])
  })

  const lined = (): TourStep => ({
    ...step(1, 1),
    shapes_l0: [{
      id: 'l1', kind: 'line', x: 0, y: 0, w: 400, h: 0, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
      points: [{ x: 0, y: 0 }, { x: 400, y: 0 }], smoothing: false, label: '', label_position: 'above', z: 0, group_id: '',
    }],
  })
  async function openLine() {
    api.adminGetTour.mockResolvedValue(detail(5, [lined()]))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    act(() => { viewerArgs.current!.onPickAnnotation('shape:l1', false) })
    return screen.getByText(/Length:/).textContent
  }

  it('measures a line with the slide\'s pixel size', async () => {
    expect(await openLine()).toMatch(/^Length: 100 µm$/)
  })

  it('measures a line with a stand-in pixel size, marked, on a slide without one', async () => {
    api.adminGetSlide.mockResolvedValue({ ...SLIDE, mpp_x: null, mpp_y: null })
    expect(await openLine()).toMatch(/^Length: 200 µm\s*\(estimated\)$/)
  })
})

describe('AdminTourEditor step label', () => {
  it('refuses to save a step without a label, and saves once one is given', async () => {
    // A step stored without a label.
    const unlabeled = { ...step(2, 2), label: '' }
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), unlabeled]))
    api.adminUpdateStep.mockResolvedValue({ step: { ...unlabeled, label: 'Overview', revision: 2 }, revision: 2 })
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1])

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findAllByText('A label is required.')).toHaveLength(2)
    expect(api.adminUpdateStep).not.toHaveBeenCalled()

    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Overview' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
    expect(api.adminUpdateStep.mock.calls[0][2]).toMatchObject({ label: 'Overview' })
  })
})

describe('AdminTourEditor save bar', () => {
  const saveBar = () => screen.queryByRole('region', { name: 'Save step' })

  it('appears only while a step is open, naming it', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
    mount()
    await screen.findByText('1. Step 1')
    expect(saveBar()).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1])
    expect(saveBar()!.textContent).toContain('Editing 2. Step 2')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(saveBar()).toBeNull()
  })

  it('keeps a keyboard user\'s place: on the open step, then back on its Edit button', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
    mount()
    await screen.findByText('1. Step 1')
    const edit = screen.getAllByRole('button', { name: 'Edit' })[1]
    edit.focus()
    fireEvent.click(edit)
    // The Edit button went as the step opened: focus is on the open step.
    expect(document.activeElement).toBe(screen.getByRole('group', { name: '2. Step 2' }))
    // The save bar goes as the step closes: focus returns to its Edit button.
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    cancel.focus()
    fireEvent.click(cancel)
    expect(saveBar()).toBeNull()
    expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'Edit' })[1])
  })

  it('leaves focus where it is when the step closes from elsewhere', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1])
    // Focus has already moved on, out of the open step, when it closes.
    const other = screen.getByRole('button', { name: 'Edit' })
    other.focus()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(saveBar()).toBeNull()
    expect(document.activeElement).toBe(other)
  })

  it('leaves focus where it is when the step opens from elsewhere', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
    mount()
    await screen.findByText('1. Step 1')
    const down = screen.getAllByRole('button', { name: '↓' })[0]
    down.focus()
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
    expect(screen.getByRole('textbox', { name: 'Label' })).toBeTruthy()
    expect(document.activeElement).toBe(down)
  })

  it('marks unsaved changes', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.queryByText('● Unsaved changes')).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Renamed' } })
    expect(screen.getByText('● Unsaved changes')).toBeTruthy()
    expect(saveBar()!.textContent).toContain('Editing 1. Renamed')
  })

  it('does not resend a failed save while Ctrl+S is still held', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminUpdateStep.mockRejectedValue(new Error('offline'))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Renamed' } })
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
    // Failed: the step stays open and the save is no longer in flight.
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false))
    // The key, still held, repeats: nothing is sent again, nor saved by the browser.
    expect(fireEvent.keyDown(window, { key: 's', ctrlKey: true, repeat: true })).toBe(false)
    await act(async () => {})
    expect(api.adminUpdateStep).toHaveBeenCalledTimes(1)
    // Pressed again, it tries again.
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(2))
  })

  it('saves on Ctrl+S or ⌘+S while a step is open, instead of the browser\'s Save page', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminUpdateStep.mockResolvedValue({ step: { ...step(1, 1), label: 'Renamed', revision: 2 }, revision: 2 })
    mount()
    await screen.findByText('1. Step 1')
    // Nothing open: the browser keeps its shortcut.
    expect(fireEvent.keyDown(window, { key: 's', ctrlKey: true })).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Renamed' } })
    expect(fireEvent.keyDown(window, { key: 's', metaKey: true })).toBe(false)
    // Held down, the key saves once.
    expect(fireEvent.keyDown(window, { key: 's', metaKey: true, repeat: true })).toBe(false)
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
    expect(api.adminUpdateStep.mock.calls[0][2]).toMatchObject({ label: 'Renamed' })
    // The save closes the step; the key, still held, does not reach the browser.
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Label' })).toBeNull())
    expect(fireEvent.keyDown(window, { key: 's', metaKey: true, repeat: true })).toBe(false)
    expect(fireEvent.keyDown(window, { key: 's', metaKey: true })).toBe(true)
    expect(api.adminUpdateStep).toHaveBeenCalledTimes(1)
  })

  it('leaves keys that only look like Ctrl+S to the browser', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminUpdateStep.mockResolvedValue({ step: { ...step(1, 1), label: 'Renamed', revision: 2 }, revision: 2 })
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Renamed' } })
    for (const key of [
      { key: 's' }, { key: 'S', shiftKey: true }, { key: 's', ctrlKey: true, shiftKey: true },
      { key: 's', ctrlKey: true, altKey: true }, { key: 'c', ctrlKey: true }, { key: 's', altKey: true },
    ]) {
      expect(fireEvent.keyDown(window, key)).toBe(true)
    }
    await act(async () => {})
    expect(api.adminUpdateStep).not.toHaveBeenCalled()
    // Caps Lock on: still Ctrl+S.
    expect(fireEvent.keyDown(window, { key: 'S', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
  })

  it('shows the step conflict on the save bar, with its choices', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminUpdateStep.mockRejectedValue(
      new ApiCodeError('adminTour.apiErr.stepConflict', undefined, { ...step(1, 1), label: 'Theirs', revision: 3 }),
    )
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const bar = await screen.findByRole('region', { name: 'Save step' })
    expect(await within(bar).findByRole('button', { name: 'Overwrite with mine' })).toBeTruthy()
    expect(within(bar).getByRole('button', { name: 'Reload (discard my changes)' })).toBeTruthy()
  })

  it('names an unlabelled step on the save bar', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [{ ...step(1, 1), label: '' }]))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('region', { name: 'Save step' }).textContent).toContain('Editing 1. (unlabeled)')
  })

  it('saves a colour still being typed as a code when Ctrl+S is pressed in its box', async () => {
    const pinned = { ...step(1, 1), pins: [{ id: 'p1', x: 5, y: 5, shape: 'pin' as const, color: 'red', rotation_deg: 0, label: 'Tumour', z: 0, group_id: '' }] }
    api.adminGetTour.mockResolvedValue(detail(5, [pinned]))
    api.adminUpdateStep.mockRejectedValue(new Error('offline'))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('Tumour'))!)
    // The box applies its colour as focus leaves it, which a shortcut does not do.
    const box = screen.getByRole('textbox', { name: 'Pick a custom color' })
    box.focus()
    fireEvent.change(box, { target: { value: '#00ff00' } })
    expect(fireEvent.keyDown(box, { key: 's', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
    expect(api.adminUpdateStep.mock.calls[0][2].pins[0].color).toBe('#00ff00')
    // Failed and still open: the user is still in the box.
    expect(document.activeElement).toBe(box)
  })

  it('counts a colour code typed and not yet applied as unsaved, for closing the tab too', async () => {
    const pinned = { ...step(1, 1), pins: [{ id: 'p1', x: 5, y: 5, shape: 'pin' as const, color: 'red', rotation_deg: 0, label: 'Tumour', z: 0, group_id: '' }] }
    api.adminGetTour.mockResolvedValue(detail(5, [pinned]))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('Tumour'))!)
    const bar = screen.getByRole('region', { name: 'Save step' })
    const leaving = () => {
      const e = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(bar.textContent).not.toContain('Unsaved changes')
    expect(leaving()).toBe(false)
    // Still in the box, so nothing applied yet: reloading would lose it.
    const box = screen.getByRole('textbox', { name: 'Pick a custom color' })
    box.focus()
    fireEvent.change(box, { target: { value: '#00ff00' } })
    expect(bar.textContent).toContain('Unsaved changes')
    expect(leaving()).toBe(true)
    // Half a code would not be applied, nor the colour shown already.
    fireEvent.change(box, { target: { value: '#00ff0' } })
    expect(bar.textContent).not.toContain('Unsaved changes')
    expect(leaving()).toBe(false)
    fireEvent.change(box, { target: { value: '#EF4444' } })
    expect(leaving()).toBe(false)
    // Applied, it is an ordinary unsaved edit.
    fireEvent.change(box, { target: { value: '#00ff00' } })
    fireEvent.blur(box)
    expect(leaving()).toBe(true)
    expect(bar.textContent).toContain('Unsaved changes')
  })

  it('stops counting a typed colour code once its box is gone', async () => {
    const pinned = { ...step(1, 1), pins: [{ id: 'p1', x: 5, y: 5, shape: 'pin' as const, color: 'red', rotation_deg: 0, label: 'Tumour', z: 0, group_id: '' }] }
    api.adminGetTour.mockResolvedValue(detail(5, [pinned]))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('Tumour'))!)
    const box = screen.getByRole('textbox', { name: 'Pick a custom color' })
    fireEvent.change(box, { target: { value: '#00ff00' } })
    fireEvent.click(within(screen.getByRole('region', { name: 'Save step' })).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('textbox', { name: 'Pick a custom color' })).toBeNull()
    const leaving = () => {
      const e = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(leaving()).toBe(false)
    // Opened again, nothing is unsaved: the code went with the box.
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('region', { name: 'Save step' }).textContent).not.toContain('Unsaved changes')
    expect(leaving()).toBe(false)
  })

  it('does not take focus off an ordinary field on Ctrl+S', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminUpdateStep.mockRejectedValue(new Error('offline'))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const label = screen.getByRole('textbox', { name: 'Label' })
    label.focus()
    fireEvent.change(label, { target: { value: 'A long label typed to its end' } })
    // A blur would scroll a long value back to its start, hiding the caret.
    const blurred = vi.fn()
    label.addEventListener('blur', blurred)
    expect(fireEvent.keyDown(label, { key: 's', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
    expect(api.adminUpdateStep.mock.calls[0][2]).toMatchObject({ label: 'A long label typed to its end' })
    expect(blurred).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(label)
  })

  it('brings a blank label into view when Save is pressed', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [{ ...step(1, 1), label: '' }]))
    mount()
    await screen.findByText(/^1\./)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Label' }))
    expect(api.adminUpdateStep).not.toHaveBeenCalled()
  })

  it('leaves the focus alone when the label is filled in', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminUpdateStep.mockResolvedValue({ step: { ...step(1, 1), revision: 2 }, revision: 2 })
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const save = screen.getByRole('button', { name: 'Save' })
    save.focus()
    fireEvent.click(save)
    expect(document.activeElement).toBe(save)
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
  })
})

describe('AdminTourEditor copy to next step', () => {
  // Step 1 holds a group of a pin and a rectangle.
  const grouped = (): TourStep => ({
    ...step(1, 1),
    pins: [{ id: 'p1', x: 5, y: 5, shape: 'pin', color: 'red', rotation_deg: 0, label: 'Tumour', z: 1_000_000, group_id: 'g1' }],
    shapes_l0: [{
      id: 's1', kind: 'rect', x: 0, y: 0, w: 10, h: 10, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
      points: [], smoothing: true, label: '', label_position: 'above', z: 0, group_id: 'g1',
    }],
  })

  async function openGroup() {
    api.adminGetTour.mockResolvedValue(detail(5, [grouped(), step(2, 2)]))
    api.adminAppendStepAnnotations.mockResolvedValue({ ok: true, pins: ['a'], shapes: ['b'], revision: 2, step: { ...step(2, 2), revision: 2 } })
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
    fireEvent.click(screen.getByRole('button', { name: /Tumour \(/ }))
  }

  it('sends a whole group in one write, as a group', async () => {
    await openGroup()
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy to next step' })[0])
    expect(await screen.findByText('2 annotations copied to next step')).toBeTruthy()
    expect(api.adminAppendStepAnnotations).toHaveBeenCalledTimes(1)
    const [tourId, stepId, body] = api.adminAppendStepAnnotations.mock.calls[0]
    expect([tourId, stepId]).toEqual([7, 2])
    expect(body.pins).toEqual([expect.objectContaining({ id: '', label: 'Tumour', group_id: 'g1' })])
    expect(body.shapes).toEqual([expect.objectContaining({ id: '', kind: 'rect', group_id: 'g1' })])
  })

  it('copies one member out of its group', async () => {
    await openGroup()
    fireEvent.click(screen.getByRole('button', { name: /Rectangle\s*\(unlabeled\)/ }))
    const copies = screen.getAllByRole('button', { name: 'Copy to next step' })
    fireEvent.click(copies[copies.length - 1])
    expect(await screen.findByText('Shape copied to next step')).toBeTruthy()
    const body = api.adminAppendStepAnnotations.mock.calls[0][2]
    expect(body.pins).toEqual([])
    expect(body.shapes).toEqual([expect.objectContaining({ id: '', group_id: '' })])
  })

  it('says why when the next step is full', async () => {
    await openGroup()
    api.adminAppendStepAnnotations.mockRejectedValue(
      new ApiCodeError('adminTour.apiErr.annotationLimit', { max: 2 }),
    )
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy to next step' })[0])
    expect(await screen.findByText('The next step already has the maximum of 2 items of this kind.')).toBeTruthy()
  })
})

describe('AdminTourEditor annotations picked on the canvas', () => {
  // Step 1: a lone pin and a group of two rectangles.
  const annotated = (): TourStep => ({
    ...step(1, 1),
    pins: [{ id: 'p1', x: 5, y: 5, shape: 'pin', color: 'red', rotation_deg: 0, label: 'Tumour', z: 1_000_000, group_id: '' }],
    shapes_l0: ['s1', 's2'].map((id, i) => ({
      id, kind: 'rect' as const, x: 0, y: 0, w: 10, h: 10, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
      points: [], smoothing: true, label: id === 's1' ? 'Margin' : '', label_position: 'above' as const, z: i, group_id: 'g1',
    })),
  })
  const pick = (key: string, additive = false) => act(() => { viewerArgs.current!.onPickAnnotation(key, additive) })
  const expanded = () => screen.getAllByRole('button', { expanded: true }).map((b) => b.textContent)

  async function openStep() {
    api.adminGetTour.mockResolvedValue(detail(5, [annotated()]))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  }

  it('opens the row of a clicked annotation', async () => {
    await openStep()
    pick('pin:p1')
    expect(screen.getByDisplayValue('Tumour')).toBeTruthy()
  })

  it('shows the open row again when its annotation is clicked again', async () => {
    // The rows brought into view (the editor also scrolls to the step's card).
    const scrolled: Element[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      if ((this as HTMLElement).dataset.annotationKey) scrolled.push(this)
    }
    try {
      await openStep()
      pick('pin:p1')
      expect(scrolled).toHaveLength(1)
      // Folded away, then clicked on the canvas again: unfolded and shown.
      fireEvent.click(screen.getByRole('button', { name: /^Annotations/, expanded: true }))
      expect(screen.queryByDisplayValue('Tumour')).toBeNull()
      pick('pin:p1')
      expect(screen.getByDisplayValue('Tumour')).toBeTruthy()
      expect(scrolled).toHaveLength(2)
      // Still open, scrolled away: brought back into view.
      pick('pin:p1')
      expect(scrolled).toHaveLength(3)
      expect((scrolled[2] as HTMLElement).dataset.annotationKey).toBe('pin:p1')
    } finally {
      Element.prototype.scrollIntoView = original
      localStorage.clear()
    }
  })

  it('opens a group first, then the member clicked again', async () => {
    await openStep()
    pick('shape:s2')
    expect(screen.getByRole('list', { name: /^Members of Margin/ })).toBeTruthy()
    expect(viewerArgs.current!.openGroupId).toBe('g1')
    expect(screen.queryByDisplayValue('Margin')).toBeNull()
    expect(expanded().some((txt) => txt?.includes('(unlabeled)'))).toBe(false)
    pick('shape:s2')
    // The member's own details, inside the open group.
    expect(expanded().some((txt) => txt?.includes('(unlabeled)'))).toBe(true)
    expect(viewerArgs.current!.openGroupId).toBe('g1')
  })

  it('adds to and takes from the selection with Shift', async () => {
    await openStep()
    pick('pin:p1', true)
    pick('shape:s1', true)
    expect(screen.getByRole('toolbar', { name: '2 selected' })).toBeTruthy()
    // A member stands for its group: the whole group is selected.
    expect([...viewerArgs.current!.highlightKeys].sort()).toEqual(['pin:p1', 'shape:s1', 'shape:s2'])
    pick('pin:p1', true)
    expect(screen.getByRole('toolbar', { name: '1 selected' })).toBeTruthy()
    expect([...viewerArgs.current!.highlightKeys].sort()).toEqual(['shape:s1', 'shape:s2'])
  })

  it('keeps drawing into a group while the group is there', async () => {
    await openStep()
    pick('shape:s2')
    fireEvent.click(screen.getByRole('button', { name: /Draw into this group/ }))
    await act(async () => {})
    expect(screen.getByRole('status').textContent).toContain('New annotations join Margin')
    // A shape drawn now joins it.
    act(() => {
      viewerArgs.current!.onAddShape({
        id: 's3', kind: 'rect', x: 20, y: 20, w: 5, h: 5, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
        points: [], smoothing: true, label: '', label_position: 'above', z: 0, group_id: '',
      })
    })
    pick('shape:s1')
    expect(within(screen.getByRole('list', { name: /^Members of Margin/ })).getAllByRole('listitem')).toHaveLength(3)
  })

  it('passes the hovered row on to the canvas, a group as its members', async () => {
    await openStep()
    // The pin is on top; the group below it.
    const groupRow = screen.getByRole('list', { name: 'Annotations' }).children[1] as HTMLElement
    fireEvent.mouseEnter(groupRow)
    expect([...viewerArgs.current!.hoverKeys].sort()).toEqual(['shape:s1', 'shape:s2'])
    fireEvent.mouseLeave(groupRow)
    expect(viewerArgs.current!.hoverKeys).toEqual([])
  })
})

describe('AdminTourEditor annotations moved on the canvas', () => {
  const line = {
    id: 's1', kind: 'line' as const, x: 0, y: 0, w: 10, h: 20, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
    points: [{ x: 0, y: 0 }, { x: 10, y: 20 }], smoothing: true, label: '', label_position: 'above' as const, z: 0, group_id: '',
  }
  const annotated = (): TourStep => ({
    ...step(1, 1),
    pins: [{ id: 'p1', x: 5, y: 5, shape: 'pin', color: 'red', rotation_deg: 0, label: 'Tumour', z: 1_000_000, group_id: '' }],
    shapes_l0: [line],
  })
  async function openStep() {
    api.adminGetTour.mockResolvedValue(detail(5, [annotated(), step(2, 2)]))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
  }

  it('counts a move as an unsaved change, and saves the step with it', async () => {
    await openStep()
    api.adminUpdateStep.mockResolvedValue({ step: annotated(), revision: 2 })
    expect(screen.queryByText(/Unsaved changes/)).toBeNull()
    act(() => { viewerArgs.current!.onMoveAnnotations(['shape:s1'], 100, -50) })
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
    const payload = api.adminUpdateStep.mock.calls[0][2]
    expect(payload.shapes_l0).toEqual([{ ...line, x: 100, y: -50, points: [{ x: 100, y: -50 }, { x: 110, y: -30 }] }])
    expect(payload.pins).toEqual(annotated().pins)
  })

  it('shows the edited step again before moving one of its annotations', async () => {
    await openStep()
    // Another step picked to look at.
    fireEvent.click(screen.getByText('2. Step 2'))
    expect(viewerArgs.current!.selectedStep.id).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'Move #1' }))
    expect(moving.set).toHaveBeenLastCalledWith(['pin:p1'])
    expect(viewerArgs.current!.selectedStep.id).toBe(1)
  })

  it('shows the slide under a move cursor while the mode is armed', async () => {
    const canvas = () => document.querySelector<HTMLElement>('.osd-with-adjust')!
    moving.keys = ['pin:p1']
    try {
      await openStep()
      expect(canvas().style.cursor).toBe('move')
      expect(screen.getByRole('button', { name: 'Move #1' }).getAttribute('aria-pressed')).toBe('true')
    } finally {
      moving.keys = null
    }
    cleanup()
    await openStep()
    expect(canvas().style.cursor).toBe('')
  })

  it('leaves the move mode as the step is closed', async () => {
    await openStep()
    moving.set.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(moving.set).toHaveBeenCalledWith(null)
  })

  it('leaves the move mode as the step is reloaded after a conflict', async () => {
    await openStep()
    api.adminUpdateStep.mockRejectedValue(
      new ApiCodeError('adminTour.apiErr.stepConflict', undefined, { ...annotated(), label: 'Theirs', revision: 3 }),
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const reload = await screen.findByRole('button', { name: 'Reload (discard my changes)' })
    moving.set.mockClear()
    fireEvent.click(reload)
    await waitFor(() => expect(moving.set).toHaveBeenCalledWith(null))
  })
})

describe('AdminTourEditor locked while a step save is out', () => {
  const pinned = (): TourStep => ({
    ...step(1, 1),
    pins: [{ id: 'p1', x: 5, y: 5, shape: 'pin', color: 'red', rotation_deg: 0, label: 'Tumour', z: 1_000_000, group_id: '' }],
  })
  const button = (name: string, i = 0) => screen.getAllByRole('button', { name })[i] as HTMLButtonElement
  const label = () => screen.getByRole('textbox', { name: 'Label' }) as HTMLInputElement
  // A disabled fieldset stops its controls in a browser, not in jsdom.
  const formLocked = () => label().closest('fieldset')!.disabled
  let answer: { ok: (v: unknown) => void; fail: (e: unknown) => void }
  // Step 1 open, its label changed, and Save pressed.
  async function saveOut() {
    api.adminGetTour.mockResolvedValue(detail(5, [pinned(), step(2, 2), step(3, 3)]))
    api.adminUpdateStep.mockReturnValue(new Promise((ok, fail) => { answer = { ok, fail } }))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(button('Edit'))
    fireEvent.change(label(), { target: { value: 'Mine' } })
    expect(formLocked()).toBe(false)
    fireEvent.click(button('Save'))
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
  }
  const landed = () => ({ step: { ...pinned(), label: 'Mine', revision: 2 }, revision: 2 })
  // Open as it was before the save, every edit kept.
  function expectUnlocked() {
    expect(formLocked()).toBe(false)
    expect(label().value).toBe('Mine')
    expect(screen.getByText('● Unsaved changes')).toBeTruthy()
    for (const b of ['Save', 'Cancel', 'Duplicate', 'Insert Step After Selected', 'Edit']) expect(button(b).disabled, b).toBe(false)
    expect(viewerArgs.current!.onPickAnnotation).toBeTypeOf('function')
    expect(assetsPanel.current!.insertLocked).toBe(false)
  }

  it('locks the form, Save and Cancel, the step list and the canvas', async () => {
    await saveOut()
    expect(formLocked()).toBe(true)
    // All of it, the annotation list and the tools too.
    for (const b of ['Move #1', 'Apply Current View']) expect(button(b).closest('fieldset[disabled]'), b).toBeTruthy()
    for (const b of ['Saving…', 'Cancel', 'Insert Step After Selected', 'Edit', 'Delete tour']) expect(button(b).disabled, b).toBe(true)
    // Those of the second step, which all work otherwise.
    for (const b of ['↑', '↓', 'Duplicate', 'Delete']) expect(button(b, 1).disabled, b).toBe(true)
    expect(viewerArgs.current!.onPickAnnotation).toBeUndefined()
    // Nor does an asset go in, which a disabled button alone would not stop.
    expect(assetsPanel.current!.insertLocked).toBe(true)
    let inserted: boolean | undefined
    act(() => { inserted = assetsPanel.current!.onInsertMarkdown('![a](/a.png)') })
    expect(inserted).toBe(false)
    // Ctrl+S sends nothing more, and is not left to the browser.
    expect(fireEvent.keyDown(window, { key: 's', ctrlKey: true })).toBe(false)
    expect(api.adminUpdateStep).toHaveBeenCalledTimes(1)
  })

  it('leaves every canvas mode as the save goes out', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [pinned()]))
    api.adminUpdateStep.mockReturnValue(new Promise(() => {}))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    for (const f of [canvas.addingPin, canvas.addingShape, moving.set]) f.mockClear()
    fireEvent.click(button('Save'))
    expect(canvas.addingPin).toHaveBeenCalledWith(false)
    expect(canvas.addingShape).toHaveBeenCalledWith(null)
    expect(moving.set).toHaveBeenCalledWith(null)
  })

  it('stays locked until the reload after the save, then closes the step', async () => {
    await saveOut()
    let reload!: (v: TourDetail) => void
    api.adminGetTour.mockReturnValue(new Promise((r) => { reload = r }))
    await act(async () => { answer.ok(landed()) })
    expect(formLocked()).toBe(true)
    await act(async () => { reload(detail(6, [{ ...pinned(), label: 'Mine', revision: 2 }, step(2, 2), step(3, 3)])) })
    expect(await screen.findByText('Step updated')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Save step' })).toBeNull()
    expect(button('Edit').disabled).toBe(false)
    expect(button('Duplicate').disabled).toBe(false)
  })

  it('unlocks with every edit kept when the save fails', async () => {
    await saveOut()
    await act(async () => { answer.fail(new Error('offline')) })
    expect(await screen.findByText('offline')).toBeTruthy()
    expectUnlocked()
  })

  it('unlocks with every edit kept when the step was changed elsewhere', async () => {
    await saveOut()
    await act(async () => {
      answer.fail(new ApiCodeError('adminTour.apiErr.stepConflict', undefined, { ...pinned(), label: 'Theirs', revision: 3 }))
    })
    expect(await screen.findByRole('button', { name: 'Overwrite with mine' })).toBeTruthy()
    expectUnlocked()
  })

  it('gives a save up after a minute without an answer, and unlocks', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await saveOut()
      const signal = api.adminUpdateStep.mock.calls[0][4] as AbortSignal
      await act(async () => { await vi.advanceTimersByTimeAsync(58_000) })
      expect(formLocked()).toBe(true)
      expect(signal.aborted).toBe(false)
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(signal.aborted).toBe(true)
      expect(screen.getByText(/No answer from the server within 60 seconds/)).toBeTruthy()
      expectUnlocked()
      // It had been saved after all: the next save says so, and offers the choice.
      api.adminUpdateStep.mockRejectedValue(new ApiCodeError('adminTour.apiErr.stepConflict', undefined, landed().step))
      fireEvent.click(button('Save'))
      expect(api.adminUpdateStep.mock.calls[1][3]).toBe(1)
      expect(await screen.findByRole('button', { name: 'Overwrite with mine' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts the reload in the same minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await saveOut()
      await act(async () => { await vi.advanceTimersByTimeAsync(40_000) })
      api.adminGetTour.mockReturnValue(new Promise(() => {}))
      await act(async () => { answer.ok(landed()) })
      expect(formLocked()).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(21_000) })
      // Saved, and said so; open, as after any reload that failed.
      expect(screen.getByText(RELOAD_FAILED)).toBeTruthy()
      expect(formLocked()).toBe(false)
      expect(screen.queryByText('● Unsaved changes')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not save in the middle of a drag, and says why', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [pinned()]))
    api.adminUpdateStep.mockReturnValue(new Promise(() => {}))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    canvas.dragging = true
    moving.set.mockClear()
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    expect(screen.getByText('Finish the drag first, then save.')).toBeTruthy()
    expect(api.adminUpdateStep).not.toHaveBeenCalled()
    // The drag goes on: its mode is not left.
    expect(moving.set).not.toHaveBeenCalled()
    expect(formLocked()).toBe(false)
    canvas.dragging = false
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
    await waitFor(() => expect(api.adminUpdateStep).toHaveBeenCalledTimes(1))
  })
})

describe('AdminTourEditor step list while a step is open', () => {
  it('folds the other steps to one line each, and unfolds them on Cancel', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2), step(3, 3)]))
    mount()
    await screen.findByText('1. Step 1')
    expect(screen.getAllByText(/^center=/)).toHaveLength(3)
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1])
    // Only the open step's form; the others keep their actions.
    expect(screen.queryAllByText(/^center=/)).toHaveLength(0)
    expect(screen.getByText('1. Step 1')).toBeTruthy()
    expect(screen.getByText('3. Step 3')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getAllByText(/^center=/)).toHaveLength(3)
  })

  it('brings the opened step to the top of the list', async () => {
    const scrolled: Element[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
    try {
      api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
      mount()
      await screen.findByText('1. Step 1')
      fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1])
      expect(scrolled).toHaveLength(1)
      expect(scrolled[0].textContent).toContain('2. Step 2')
      expect(scrolled[0].contains(screen.getByRole('textbox', { name: 'Label' }))).toBe(true)
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })
})

describe('AdminTourEditor tour title', () => {
  it('holds the title still while its save is in flight, and sends it once', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    let finish!: (v: unknown) => void
    api.adminUpdateTour.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    const input = screen.getByDisplayValue('Tour') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Renamed' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(input.readOnly).toBe(true))
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.getByDisplayValue('Renamed')).toBe(input)

    const saved = detail(6, [step(1, 1)]).tour
    finish({ tour: { ...saved, title: 'Renamed' } })
    expect(await screen.findByText('Renamed')).toBeTruthy()
    expect(api.adminUpdateTour).toHaveBeenCalledTimes(1)
    expect(api.adminUpdateTour.mock.calls[0][1]).toEqual({ title: 'Renamed' })
  })
})

describe('AdminTourEditor writes that carry the tour revision', () => {
  it('holds a step delete and the visibility while a reorder is out', async () => {
    // Each sends the tour revision: two out at once would refuse the second
    // as "changed elsewhere".
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
    api.adminReorderSteps.mockReturnValue(new Promise(() => {}))
    mount()
    await screen.findByText('2. Step 2')
    fireEvent.click(upButtons()[1])
    await waitFor(() => expect(api.adminReorderSteps).toHaveBeenCalledTimes(1))
    const deletes = screen.getAllByRole('button', { name: 'Delete' }) as HTMLButtonElement[]
    expect(deletes.every((b) => b.disabled)).toBe(true)
    expect((screen.getByRole('button', { name: 'Add Step from Current View' }) as HTMLButtonElement).disabled).toBe(true)
    expect(api.adminDeleteStep).not.toHaveBeenCalled()
    // The visibility, the tour's metadata (its save sends the tour revision
    // too) and Delete tour wait as well.
    expect((screen.getByRole('button', { name: 'Open' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /^Metadata/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Delete tour' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("keeps a pin placed and a step picked while an add / duplicate is out", async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
    let finish: (v: unknown) => void = () => {}
    api.adminAddStep.mockReturnValue(new Promise((r) => { finish = r }))
    const sent = { x: 1, y: 1 }
    pin.current = sent
    mount()
    await screen.findByText('2. Step 2')
    fireEvent.click(screen.getByRole('button', { name: 'Add Step from Current View' }))
    await waitFor(() => expect(api.adminAddStep).toHaveBeenCalledTimes(1))
    // The user picks step 1 while the add is out.
    fireEvent.click(screen.getByText('1. Step 1'))
    await act(async () => finish({ id: 3, revision: 6 }))
    await waitFor(() => expect(pin.set).toHaveBeenCalled())
    // The pin is cleared only if it is still the one sent.
    const calls = pin.set.mock.calls
    const update = calls[calls.length - 1][0] as (p: unknown) => unknown
    expect(update(sent)).toBeNull()
    const placedMeanwhile = { x: 2, y: 2 }
    expect(update(placedMeanwhile)).toBe(placedMeanwhile)
    // And the step picked meanwhile stays selected.
    expect(screen.getByText('Selected: 1. Step 1')).toBeTruthy()
  })

  it('keeps a step picked while a step delete is out', async () => {
    // The delete clears the selection only if it is still the deleted step.
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1), step(2, 2)]))
    let finish: (v: unknown) => void = () => {}
    api.adminDeleteStep.mockReturnValue(new Promise((r) => { finish = r }))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mount()
    await screen.findByText('2. Step 2')
    fireEvent.click(screen.getByText('2. Step 2'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1])
    await waitFor(() => expect(api.adminDeleteStep).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByText('1. Step 1'))
    await act(async () => finish({ revision: 6 }))
    expect(screen.getByText('Selected: 1. Step 1')).toBeTruthy()
    vi.mocked(window.confirm).mockRestore()
  })

  it("doesn't save the title (Enter) while Delete tour is out", async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminDeleteTour.mockReturnValue(new Promise(() => {}))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    const title = screen.getByDisplayValue('Tour') as HTMLInputElement
    fireEvent.change(title, { target: { value: 'Tour 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Delete tour' }))
    await waitFor(() => expect(api.adminDeleteTour).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(title, { key: 'Enter' })
    expect(api.adminUpdateTour).not.toHaveBeenCalled()
    vi.mocked(window.confirm).mockRestore()
  })
})

describe('AdminTourEditor unsaved-changes prompts', () => {
  it('names the title, not the step, when only the title is unsaved', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    fireEvent.change(screen.getByDisplayValue('Tour'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('link', { name: '← Dashboard' }))
    expect(confirmSpy).toHaveBeenCalledWith('You have unsaved changes to the tour title. Discard them?')
    confirmSpy.mockRestore()
  })

  it("doesn't ask about the step when cancelling an unchanged step editor beside an unsaved title", async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    fireEvent.change(screen.getByDisplayValue('Tour'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('textbox', { name: 'Label' })).toBeTruthy()
    // The title row and the step editor each have a Cancel; the step's is last.
    const cancels = screen.getAllByRole('button', { name: 'Cancel' })
    fireEvent.click(cancels[cancels.length - 1])
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox', { name: 'Label' })).toBeNull()
    // The title edit is still open.
    expect(screen.getByDisplayValue('Renamed')).toBeTruthy()
    confirmSpy.mockRestore()
  })

  it('names the metadata when only the metadata dialog holds unsaved picks', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminListMetadataOptions.mockResolvedValue({ options: { level: ['basic', 'advanced'] } })
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mount()
    await screen.findByText('1. Step 1')
    const open = screen.getByRole('button', { name: 'Metadata' }) as HTMLButtonElement
    await waitFor(() => expect(open.disabled).toBe(false))
    fireEvent.click(open)
    const advanced = await screen.findByLabelText('advanced', { exact: false })
    fireEvent.click(advanced)
    // Leaving the editor (here its dashboard link) names the metadata too.
    fireEvent.click(screen.getByRole('link', { name: '← Dashboard' }))
    expect(confirmSpy).toHaveBeenLastCalledWith('You have unsaved changes to the tour metadata. Discard them?')
    // And so does the dialog's own Cancel.
    const cancels = screen.getAllByRole('button', { name: 'Cancel' })
    fireEvent.click(cancels[cancels.length - 1])
    expect(confirmSpy).toHaveBeenLastCalledWith('You have unsaved changes to the tour metadata. Discard them?')
    expect(screen.getByRole('dialog')).toBeTruthy()
    confirmSpy.mockRestore()
  })

  it('names the metadata when browser Back is pressed over unsaved picks', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    api.adminListMetadataOptions.mockResolvedValue({ options: { level: ['basic', 'advanced'] } })
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mount()
    await screen.findByText('1. Step 1')
    const open = screen.getByRole('button', { name: 'Metadata' }) as HTMLButtonElement
    await waitFor(() => expect(open.disabled).toBe(false))
    fireEvent.click(open)
    fireEvent.click(await screen.findByLabelText('advanced', { exact: false }))
    // The guard (useUnsavedNavigationGuard) works on window.history directly.
    await act(async () => { window.history.back() })
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledWith('You have unsaved changes to the tour metadata. Discard them?'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    confirmSpy.mockRestore()
  })

  it('says just "changes" when the step and the title are both unsaved', async () => {
    api.adminGetTour.mockResolvedValue(detail(5, [step(1, 1)]))
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mount()
    await screen.findByText('1. Step 1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    fireEvent.change(screen.getByDisplayValue('Tour'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('link', { name: '← Dashboard' }))
    expect(confirmSpy).toHaveBeenCalledWith('You have unsaved changes. Discard them?')
    // Cancelling the step editor still asks about the step alone.
    const cancels = screen.getAllByRole('button', { name: 'Cancel' })
    fireEvent.click(cancels[cancels.length - 1])
    expect(confirmSpy).toHaveBeenLastCalledWith('You have unsaved changes in this step. Discard them?')
    confirmSpy.mockRestore()
  })
})
