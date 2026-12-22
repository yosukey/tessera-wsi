// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A viewer double that records its handlers so a test can raise OSD's canvas
// events by hand, with an identity pixel -> image mapping (a click at (x, y)
// lands on image pixel (x, y)).
type FakeViewer = {
  element: HTMLDivElement
  fire: (name: string, ev: Record<string, unknown>) => Record<string, unknown>
  // Every overlay ever added, in the order added.
  overlays: HTMLElement[]
  // The overlays on screen now, bottom of the stack first (OSD stacks them
  // by the order of their wrappers in its container).
  shown: () => HTMLElement[]
  // Where each overlay is placed now (viewport units, here image pixels).
  at: Map<HTMLElement, { x: number; y: number; width?: number; height?: number }>
  updateOverlay: ReturnType<typeof vi.fn>
  viewport: { setRotation: ReturnType<typeof vi.fn>; fitBounds: ReturnType<typeof vi.fn>; panTo: ReturnType<typeof vi.fn> }
}
const osd = vi.hoisted(() => ({ viewers: [] as FakeViewer[], options: [] as Record<string, unknown>[] }))
vi.mock('openseadragon', () => {
  class Point { constructor(public x: number, public y: number) {} }
  class Rect {
    constructor(public x: number, public y: number, public width: number, public height: number) {}
    rotate() { return this }
  }
  const OpenSeadragon = Object.assign((options: Record<string, unknown>) => {
    osd.options.push(options)
    const handlers: Record<string, Array<(ev: unknown) => void>> = {}
    const add = (name: string, fn: (ev: unknown) => void) => { (handlers[name] ||= []).push(fn) }
    const v = {
      element: document.createElement('div'),
      addHandler: add,
      addOnceHandler: add,
      removeHandler: () => {},
      destroy: () => {},
      overlays: [] as HTMLElement[],
      container: document.createElement('div'),
      // As OSD does: each overlay in a wrapper, appended to its container.
      at: new Map<HTMLElement, Point | Rect>(),
      updateOverlay: vi.fn((el: HTMLElement, location: Point | Rect) => { v.at.set(el, location) }),
      addOverlay(o: { element: HTMLElement; location: Point | Rect }) {
        v.overlays.push(o.element)
        v.at.set(o.element, o.location)
        const wrap = document.createElement('div')
        wrap.className = 'openseadragon-overlay-wrapper'
        wrap.appendChild(o.element)
        v.container.appendChild(wrap)
      },
      removeOverlay(el: HTMLElement) { if (el.parentElement?.parentElement === v.container) el.parentElement.remove() },
      shown: () => [...v.container.children].map((w) => w.firstElementChild as HTMLElement),
      // One event for every handler, as OSD raises it; returned so a test
      // can read what the handlers did to it.
      fire: (name: string, ev: Record<string, unknown>) => {
        const e = { preventDefaultAction: false, ...ev }
        for (const fn of handlers[name] || []) fn(e)
        return e
      },
      viewport: {
        getRotation: () => 0,
        getBounds: () => new Rect(0, 0, 1, 1),
        setRotation: vi.fn(),
        fitBounds: vi.fn(),
        pointFromPixel: (p: Point) => p,
        viewportToImageCoordinates: (p: Point) => new Point(p.x, p.y),
        imageToViewportCoordinates: (p: Point) => p,
        imageToViewportRectangle: (r: Rect) => r,
        pixelFromPoint: (p: Point) => p,
        getContainerSize: () => new Point(800, 600),
        panTo: vi.fn(),
      },
    }
    osd.viewers.push(v)
    return v
  }, { Point, Rect, Placement: { BOTTOM: 'BOTTOM', CENTER: 'CENTER', TOP: 'TOP', LEFT: 'LEFT', RIGHT: 'RIGHT' } })
  return { default: OpenSeadragon }
})
const noFlip = vi.hoisted(() => ({ attached: [] as unknown[], detached: [] as unknown[] }))
// When the two-finger twist is told to ignore the touches.
const twist = vi.hoisted(() => ({ ignored: null as null | (() => boolean) }))
vi.mock('../lib/osd', () => ({
  OSD_PREFIX_URL: '/osd-images/',
  osdMaxTilesPerFrame: () => 4,
  loadTileSource: async (id: string) => ({ ok: true, tileSource: `/dzi/${id}.dzi` }),
  attachZoomClamp: () => () => {},
  attachTwoFingerRotate: (_v: unknown, ignored: () => boolean) => { twist.ignored = ignored; return () => {} },
  attachHomeResetsRotation: () => () => {},
  attachNoFlipKey: (v: unknown) => {
    noFlip.attached.push(v)
    return () => { noFlip.detached.push(v) }
  },
  attachMouseCoordsTracker: () => () => {},
  attachOpenFailed: () => () => {},
}))
vi.mock('../lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/api')>()
  return {
    ...real,
    getViewerSettings: vi.fn(async () => ({ ...real.DEFAULT_VIEWER_SETTINGS })),
    isStaffFromToken: () => false,
  }
})

import type { EditState, Step } from '../lib/tourEditHelpers'
import { moveAnnotations } from '../lib/tourMove'
import { pin, shape } from '../test/annotations'
import { useTourViewer } from './useTourViewer'

type HookArgs = Parameters<typeof useTourViewer>[0]
type HookResult = ReturnType<typeof useTourViewer>

const tour = { slide_id: 1 }
const slideObj = () => ({ id: 1, public_id: 's1', tile_version: 1 })
const stepObj = (id: number) => ({ id, order: id, center_x: 100, center_y: 200, fov_um_w: 50, fov_um_h: 40, rotation_deg: 0, pins: [], shapes_l0: [] }) as unknown as Step
const editStateFor = (over: Partial<EditState> = {}): EditState => ({
  label: '', description_md: '', rotation_deg: '0', fov_um_w: '50', fov_um_h: '40',
  center_x: '100', center_y: '200', pins: [], shapes_l0: [], transition_mode: 'smooth',
  ...over,
} as EditState)

let latest: HookResult
function Harness(props: HookArgs) {
  latest = useTourViewer(props)
  return <div ref={latest.viewerDivRef} />
}

const onAddPin = vi.fn()
const onAddShape = vi.fn()
function baseArgs(over: Partial<HookArgs> = {}): HookArgs {
  return {
    tour, slide: slideObj(), debugMode: false, selectedStep: null,
    editState: editStateFor(), editingStep: null, onAddPin, onAddShape,
    ...over,
  }
}

// As OSD ends a drag: a release, which carries Shift in the browser event only,
// then a drag-end (returned). canvas-click follows, where a test needs it.
// `clicked` ends a press without a drag.
function letGo(v: FakeViewer, { shift, ...ev }: { position: { x: number; y: number }; shift?: boolean; pointerType?: string }) {
  v.fire('canvas-release', { ...ev, originalEvent: { shiftKey: !!shift } })
  return v.fire('canvas-drag-end', { ...ev, shift: !!shift })
}
function clicked(v: FakeViewer, ev: { position: { x: number; y: number }; quick?: boolean; pointerType?: string }) {
  v.fire('canvas-release', { position: ev.position, pointerType: ev.pointerType })
  return v.fire('canvas-click', ev)
}
// The DOM events the hook listens for itself.
const touchEvent = (v: FakeViewer, type: 'pointerdown' | 'pointercancel', isPrimary: boolean, pointerType = 'touch') =>
  v.element.dispatchEvent(Object.assign(new Event(type), { isPrimary, pointerType }))

// Mount, wait for the viewer to be built, and let it "open".
async function mount(args: HookArgs) {
  const view = render(<Harness {...args} />)
  await waitFor(() => expect(osd.viewers).toHaveLength(1))
  const v = osd.viewers[0]
  act(() => v.fire('open', {}))
  return { v, rerender: (next: HookArgs) => view.rerender(<Harness {...next} />), unmount: view.unmount }
}

beforeEach(() => {
  osd.viewers.length = 0
  osd.options.length = 0
  noFlip.attached.length = 0
  noFlip.detached.length = 0
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('useTourViewer pin placement', () => {
  // OSD raises canvas-click on every release over the canvas — the end of a
  // drag-pan, the last finger lifting after a pinch — so a gesture is told
  // from a click by what happened since the press.
  function click(v: FakeViewer, x: number, y: number, quick = true) {
    v.fire('canvas-press', { position: { x, y } })
    clicked(v, { position: { x, y }, quick })
  }

  it('places a pin on a click, not at the end of a pan or a pinch', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingPin(true))
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 20, y: 30 } })
      v.fire('canvas-drag', { position: { x: 30, y: 40 } })
      clicked(v, { position: { x: 30, y: 40 }, quick: false })
    })
    // A short, fast flick still counts as a pan, whatever OSD's quick says.
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 30, y: 0 } })
      clicked(v, { position: { x: 30, y: 0 }, quick: true })
    })
    act(() => {
      v.fire('canvas-press', { position: { x: 10, y: 10 } })
      v.fire('canvas-pinch', {})
      clicked(v, { position: { x: 12, y: 12 }, quick: false })
    })
    expect(onAddPin).not.toHaveBeenCalled()
    // Still armed, so the click the user then makes drops the pin.
    expect(latest.addingPin).toBe(true)
    act(() => click(v, 10, 20))
    expect(onAddPin).toHaveBeenCalledTimes(1)
    expect(onAddPin).toHaveBeenCalledWith(10, 20)
    expect(latest.pendingPin).toEqual({ x: 10, y: 20 })
    expect(latest.addingPin).toBe(false)
  })

  it('places a pin on a slow click and on a press with a little jitter', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingPin(true))
    // Held past clickTimeThreshold: OSD says quick=false, but nothing moved.
    act(() => click(v, 10, 20, false))
    expect(onAddPin).toHaveBeenLastCalledWith(10, 20)
    act(() => latest.setAddingPin(true))
    // A pen / finger that wobbles a few pixels (past OSD's 5 px
    // clickDistThreshold) is still a press in place.
    act(() => {
      v.fire('canvas-press', { position: { x: 50, y: 50 } })
      v.fire('canvas-drag', { position: { x: 54, y: 53 } })
      v.fire('canvas-drag', { position: { x: 57, y: 51 } })
      clicked(v, { position: { x: 57, y: 51 }, quick: false })
    })
    expect(onAddPin).toHaveBeenCalledTimes(2)
    expect(onAddPin).toHaveBeenLastCalledWith(57, 51)
  })

  it('places no pin from a two-finger tap', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingPin(true))
    // The second finger lands (a non-primary pointer) and both lift before
    // either moved enough for OSD to report a pinch.
    act(() => {
      v.element.dispatchEvent(Object.assign(new Event('pointerdown'), { isPrimary: true, pointerType: 'touch' }))
      v.fire('canvas-press', { position: { x: 10, y: 10 } })
      v.element.dispatchEvent(Object.assign(new Event('pointerdown'), { isPrimary: false, pointerType: 'touch' }))
      clicked(v, { position: { x: 10, y: 10 }, quick: true })
    })
    expect(onAddPin).not.toHaveBeenCalled()
    expect(latest.addingPin).toBe(true)
    act(() => click(v, 10, 20))
    expect(onAddPin).toHaveBeenCalledWith(10, 20)
  })

  // What OSD raises for a hand resting on the screen, around a pen's tap.
  const pen = (v: FakeViewer, name: string, x = 10, y = 20) => v.fire(name, { position: { x, y }, pointerType: 'pen' })
  const hand = (v: FakeViewer, name: string, x: number) => v.fire(name, { position: { x, y: 500 }, pointerType: 'touch' })
  it.each([
    ['there first, and shifting', (v: FakeViewer) => {
      hand(v, 'canvas-press', 300); hand(v, 'canvas-drag', 320); pen(v, 'canvas-press'); hand(v, 'canvas-drag', 330)
    }],
    ['landing after the pen', (v: FakeViewer) => {
      pen(v, 'canvas-press'); hand(v, 'canvas-press', 300); hand(v, 'canvas-drag', 320)
    }],
    ['in two places', (v: FakeViewer) => {
      hand(v, 'canvas-press', 300); pen(v, 'canvas-press'); touchEvent(v, 'pointerdown', false); hand(v, 'canvas-pinch', 300)
    }],
    ['lifting before the pen', (v: FakeViewer) => {
      hand(v, 'canvas-press', 300); pen(v, 'canvas-press'); hand(v, 'canvas-release', 300); hand(v, 'canvas-click', 300)
    }],
    ['taken away by the browser', (v: FakeViewer) => {
      hand(v, 'canvas-press', 300); pen(v, 'canvas-press'); touchEvent(v, 'pointercancel', true)
    }],
  ])('places a pin where the pen taps, with a hand %s', async (_, around) => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingPin(true))
    act(() => { around(v) })
    expect(onAddPin).not.toHaveBeenCalled()
    act(() => { pen(v, 'canvas-release'); pen(v, 'canvas-click') })
    expect(onAddPin.mock.calls).toEqual([[10, 20]])
    expect(latest.addingPin).toBe(false)
    // The hand lifts later: armed again meanwhile, it places nothing.
    act(() => latest.setAddingPin(true))
    act(() => { hand(v, 'canvas-release', 330); hand(v, 'canvas-click', 330) })
    expect(onAddPin).toHaveBeenCalledTimes(1)
    act(() => { hand(v, 'canvas-press', 40); hand(v, 'canvas-release', 40); hand(v, 'canvas-click', 40) })
    expect(onAddPin).toHaveBeenLastCalledWith(40, 500)
  })

  it('keeps the slide still under a hand while the pen taps', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingPin(true))
    const seen: unknown[] = []
    act(() => {
      pen(v, 'canvas-press'); hand(v, 'canvas-press', 300)
      seen.push(hand(v, 'canvas-drag', 320).preventDefaultAction)
      expect(v.fire('canvas-pinch', { pointerType: 'touch' })).toMatchObject({ preventDefaultPanAction: true, preventDefaultZoomAction: true })
      pen(v, 'canvas-release'); pen(v, 'canvas-click')
      seen.push(hand(v, 'canvas-drag', 330).preventDefaultAction, hand(v, 'canvas-drag-end', 330).preventDefaultAction)
    })
    expect(seen).toEqual([true, true, true])
    // A pen dragged with the pin tool pans, as a finger does, and places nothing.
    onAddPin.mockClear()
    act(() => latest.setAddingPin(true))
    let panned: Record<string, unknown> = {}
    act(() => { pen(v, 'canvas-press'); panned = pen(v, 'canvas-drag', 60); pen(v, 'canvas-release', 60); pen(v, 'canvas-click', 60) })
    expect(panned.preventDefaultAction).toBe(false)
    expect(onAddPin).not.toHaveBeenCalled()
    expect(latest.addingPin).toBe(true)
  })

  it('takes a finger for a finger again once the browser took the pen away', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingPin(true))
    act(() => { pen(v, 'canvas-press'); touchEvent(v, 'pointercancel', true, 'pen') })
    act(() => { hand(v, 'canvas-press', 40); hand(v, 'canvas-release', 40); hand(v, 'canvas-click', 40) })
    expect(onAddPin.mock.calls).toEqual([[40, 500]])
  })

  it('places no pin by a hand lifted after the pen left the slide', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingPin(true))
    act(() => {
      hand(v, 'canvas-press', 300); pen(v, 'canvas-press', 2, 20)
      // Let go outside, for which OSD raises no click.
      v.fire('canvas-release', { position: { x: -2, y: 20 }, pointerType: 'pen', insideElementReleased: false })
      hand(v, 'canvas-release', 300); hand(v, 'canvas-click', 300)
    })
    expect(onAddPin).not.toHaveBeenCalled()
  })

  it('ignores clicks while not in pin mode', async () => {
    const { v } = await mount(baseArgs())
    act(() => click(v, 10, 20))
    expect(onAddPin).not.toHaveBeenCalled()
  })
})

describe('useTourViewer shape drawing', () => {
  it('commits a dragged rectangle', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape('rect'))
    act(() => {
      v.fire('canvas-press', { position: { x: 10, y: 20 } })
      v.fire('canvas-drag', { position: { x: 40, y: 60 } })
      letGo(v, { position: { x: 50, y: 70 } })
    })
    expect(onAddShape).toHaveBeenCalledTimes(1)
    expect(onAddShape.mock.calls[0][0]).toMatchObject({ kind: 'rect', x: 10, y: 20, w: 40, h: 50 })
    expect(latest.addingShape).toBeNull()
  })

  it('commits a dragged line as its two ends', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape('line'))
    act(() => {
      v.fire('canvas-press', { position: { x: 10, y: 20 } })
      v.fire('canvas-drag', { position: { x: 40, y: 60 } })
      letGo(v, { position: { x: 70, y: 20 } })
    })
    expect(onAddShape).toHaveBeenCalledTimes(1)
    expect(onAddShape.mock.calls[0][0]).toMatchObject({
      kind: 'line', group_id: '', points: [{ x: 10, y: 20 }, { x: 70, y: 20 }],
      // A level line still has a box OSD can place.
      x: 10, y: 20, w: 60, h: 1,
    })
  })

  it('snaps a line to 45° while Shift is held', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape('line'))
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 20, y: 40 } })
      letGo(v, { position: { x: 30, y: 40 }, shift: true })
    })
    const [, end] = onAddShape.mock.calls[0][0].points
    expect(end.x).toBeCloseTo(50 / Math.SQRT2)
    expect(end.y).toBeCloseTo(50 / Math.SQRT2)
  })

  it('snaps a line to 45° on screen when the viewer is turned', async () => {
    const { v } = await mount(baseArgs())
    ;(v.viewport as unknown as { getRotation: () => number }).getRotation = () => 30
    act(() => latest.setAddingShape('line'))
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 80, y: 0 } })
      letGo(v, { position: { x: 100, y: 0 }, shift: true })
    })
    // Level on the slide is 30° on screen: snapped to 45° there, 15° here.
    const [, end] = onAddShape.mock.calls[0][0].points
    expect(end.x).toBeCloseTo(100 * Math.cos(Math.PI / 12))
    expect(end.y).toBeCloseTo(100 * Math.sin(Math.PI / 12))
  })

  it('shows the line snapped the same way while it is dragged on a turned viewer', async () => {
    const { v } = await mount(baseArgs())
    ;(v.viewport as unknown as { getRotation: () => number }).getRotation = () => 30
    act(() => latest.setAddingShape('line'))
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 100, y: 0 }, shift: true })
    })
    await waitFor(() => expect(latest.draftShape?.kind).toBe('line'))
    const end = latest.draftShape!.points[1]
    expect(end.x).toBeCloseTo(100 * Math.cos(Math.PI / 12))
    expect(end.y).toBeCloseTo(100 * Math.sin(Math.PI / 12))
  })

  it('keeps the snap of a drag that held Shift until just before the release', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape('line'))
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 30, y: 40 }, shift: true })
      letGo(v, { position: { x: 30, y: 40 } })
    })
    const [, end] = onAddShape.mock.calls[0][0].points
    expect(end.x).toBeCloseTo(50 / Math.SQRT2)
    expect(end.y).toBeCloseTo(50 / Math.SQRT2)
  })

  it('draws a bracket with its arms left of the drag: top to bottom is "["', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape('bracket'))
    act(() => {
      v.fire('canvas-press', { position: { x: 100, y: 0 } })
      v.fire('canvas-drag', { position: { x: 100, y: 200 } })
    })
    // The draft shows the bracket while dragging.
    await waitFor(() => expect(latest.draftShape?.kind).toBe('bracket'))
    act(() => letGo(v, { position: { x: 100, y: 400 } }))
    expect(onAddShape.mock.calls[0][0]).toMatchObject({
      kind: 'bracket',
      points: [{ x: 140, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 400 }, { x: 140, y: 400 }],
    })
  })

  it.each(['line', 'bracket'] as const)('draws no %s from a tap', async (kind) => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape(kind))
    act(() => {
      v.fire('canvas-press', { position: { x: 10, y: 10 } })
      clicked(v, { position: { x: 10, y: 10 }, quick: true })
    })
    expect(latest.addingShape).toBe(kind)
    act(() => {
      v.fire('canvas-press', { position: { x: 10, y: 10 } })
      v.fire('canvas-drag', { position: { x: 10, y: 11 } })
      letGo(v, { position: { x: 10, y: 11 } })
    })
    expect(onAddShape).not.toHaveBeenCalled()
  })

  it.each(['rect', 'circle', 'freehand', 'line', 'bracket'] as const)('draws no %s from a pinch', async (kind) => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape(kind))
    act(() => {
      // The first finger lands and moves a little before the second one does
      // (fingers rarely land in the same frame), so OSD has already reported
      // a one-finger drag; the pinch then zooms, and lifting the fingers ends
      // the "drag".
      v.fire('canvas-press', { position: { x: 10, y: 20 } })
      v.fire('canvas-drag', { position: { x: 13, y: 22 } })
      v.fire('canvas-drag', { position: { x: 16, y: 25 } })
      v.fire('canvas-pinch', {})
      letGo(v, { position: { x: 200, y: 300 } })
    })
    expect(onAddShape).not.toHaveBeenCalled()
    expect(latest.draftShape).toBeNull()
    // The mode stays armed for the drag the user meant to draw.
    expect(latest.addingShape).toBe(kind)
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 20, y: 20 } })
      v.fire('canvas-drag', { position: { x: 40, y: 40 } })
      letGo(v, { position: { x: 40, y: 40 } })
    })
    expect(onAddShape).toHaveBeenCalledTimes(1)
    expect(onAddShape.mock.calls[0][0]).toMatchObject({ kind })
  })

  const KINDS = ['rect', 'circle', 'freehand', 'line', 'bracket'] as const
  // One contact of a kind of pointer, by the events OSD raises for it.
  const contact = (v: FakeViewer, pointerType: string) => ({
    press: (x: number, y: number) => v.fire('canvas-press', { position: { x, y }, pointerType }),
    drag: (x: number, y: number) => v.fire('canvas-drag', { position: { x, y }, pointerType }),
    release: (x: number, y: number) => v.fire('canvas-release', { position: { x, y }, pointerType }),
    dragEnd: (x: number, y: number) => v.fire('canvas-drag-end', { position: { x, y }, pointerType }),
  })
  const frame = () => act(() => new Promise<void>((r) => { requestAnimationFrame(() => r()) }))
  // Drawn by one pointer from (0, 0) to (40, 60), alone.
  async function drawnAlone(kind: (typeof KINDS)[number]) {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape(kind))
    const pen = contact(v, 'pen')
    act(() => { pen.press(0, 0); pen.drag(20, 25); pen.drag(40, 60); pen.release(40, 60); pen.dragEnd(40, 60) })
    const { id: _, ...shape } = onAddShape.mock.calls[0][0]
    cleanup()
    osd.viewers.length = 0
    onAddShape.mockClear()
    return shape
  }

  it.each(KINDS)('draws no %s from a two-finger tap', async (kind) => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape(kind))
    const finger = contact(v, 'touch')
    act(() => { finger.press(0, 0); finger.drag(2, 0) })
    await frame()
    act(() => touchEvent(v, 'pointerdown', false))
    expect(latest.draftShape).toBeNull()
    expect(latest.isDragging()).toBe(false)
    // The first finger lifts first: OSD ends its drag where the second one is.
    act(() => { finger.release(220, 60); finger.dragEnd(220, 60) })
    expect(onAddShape).not.toHaveBeenCalled()
    expect(latest.addingShape).toBe(kind)
  })

  it.each(KINDS)('draws a %s by the pen alone, whatever a palm does beside it', async (kind) => {
    const alone = await drawnAlone(kind)
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape(kind))
    const pen = contact(v, 'pen')
    const palm = contact(v, 'touch')
    let slid: Record<string, unknown> = {}
    let spread: Record<string, unknown> = {}
    // There first, and sliding; the pen takes over from it, and keeps the drag
    // when the hand is put down again before the pen has moved.
    act(() => { palm.press(300, 300); palm.drag(320, 310); pen.press(0, 0); palm.drag(330, 310) })
    act(() => { palm.release(330, 310); palm.press(330, 310) })
    act(() => { pen.drag(20, 25); slid = palm.drag(340, 310) })
    // A second place of the hand lands, and the two spread.
    act(() => {
      touchEvent(v, 'pointerdown', false)
      spread = v.fire('canvas-pinch', { pointerType: 'touch' })
      touchEvent(v, 'pointercancel', false)
    })
    // The slide stays where it is.
    expect(slid.preventDefaultAction).toBe(true)
    expect(spread).toMatchObject({ preventDefaultPanAction: true, preventDefaultZoomAction: true })
    expect(twist.ignored!()).toBe(true)
    // The hand lifts and comes down again. OSD gives it the end of the drag,
    // and the pen, not moving again, gets none of its own.
    act(() => { pen.drag(40, 60); palm.release(340, 310); palm.dragEnd(340, 310); palm.press(300, 300) })
    expect(onAddShape).not.toHaveBeenCalled()
    act(() => { pen.release(40, 60) })
    expect(onAddShape).toHaveBeenCalledTimes(1)
    const { id: _, ...shape } = onAddShape.mock.calls[0][0]
    expect(shape).toEqual(alone)
    expect(latest.addingShape).toBeNull()
    // Nor does what is left of the hand pan, turn or draw.
    act(() => { slid = palm.drag(310, 300); palm.release(310, 300) })
    expect(slid.preventDefaultAction).toBe(true)
    expect(twist.ignored!()).toBe(true)
    expect(onAddShape).toHaveBeenCalledTimes(1)
    // A finger that lands after it has lifted is a finger again.
    act(() => { palm.press(300, 300); slid = palm.drag(320, 300) })
    expect(slid.preventDefaultAction).toBe(false)
    expect(twist.ignored!()).toBe(false)
  })

  it('draws by the mouse alone, whatever touches the screen beside it', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape('rect'))
    const mouse = contact(v, 'mouse')
    const finger = contact(v, 'touch')
    act(() => { mouse.press(0, 0); mouse.drag(20, 25); finger.press(300, 300); finger.drag(320, 310); finger.release(320, 310) })
    expect(onAddShape).not.toHaveBeenCalled()
    act(() => { mouse.drag(40, 60); mouse.release(40, 60) })
    expect(onAddShape.mock.calls[0][0]).toMatchObject({ x: 0, y: 0, w: 40, h: 60 })
  })

  it.each(KINDS)('drops the draft of a %s when the browser takes the touch away', async (kind) => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape(kind))
    const finger = contact(v, 'touch')
    act(() => { finger.press(0, 0); finger.drag(20, 25); finger.drag(40, 60) })
    await frame()
    expect(latest.draftShape).not.toBeNull()
    // The last move's draft is still queued.
    act(() => { finger.drag(50, 60); touchEvent(v, 'pointercancel', true) })
    await frame()
    expect(latest.draftShape).toBeNull()
    expect(latest.isDragging()).toBe(false)
    expect(latest.addingShape).toBe(kind)
    act(() => { finger.press(0, 0); finger.drag(40, 60); finger.release(40, 60) })
    expect(onAddShape).toHaveBeenCalledTimes(1)
  })

  it('is no longer the pen\'s once a tap of it is over: a finger draws next', async () => {
    const { v } = await mount(baseArgs())
    act(() => latest.setAddingShape('rect'))
    const pen = contact(v, 'pen')
    const finger = contact(v, 'touch')
    act(() => { pen.press(5, 5); pen.release(5, 5) })
    act(() => { finger.press(0, 0); finger.drag(40, 60); finger.release(40, 60) })
    expect(onAddShape.mock.calls[0][0]).toMatchObject({ x: 0, y: 0, w: 40, h: 60 })
  })

  it('never zooms by a click, of a mouse or a pen', async () => {
    await mount(baseArgs())
    expect(osd.options[0]).toMatchObject({
      gestureSettingsMouse: { clickToZoom: false },
      gestureSettingsPen: { clickToZoom: false },
    })
  })
})

describe('useTourViewer groups on the canvas', () => {
  const groupedStep = () => ({
    ...stepObj(1),
    pins: [{ id: 'p1', x: 50, y: 60, shape: 'pin', color: 'red', rotation_deg: 0, label: '', z: 1_000_000, group_id: 'g1' }],
    shapes_l0: [{
      id: 's1', kind: 'rect', x: 0, y: 0, w: 10, h: 20, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
      points: [], smoothing: true, label: '', label_position: 'above', z: 0, group_id: 'g1',
    }],
  }) as unknown as Step

  function editing(openGroupId: string | null) {
    const st = groupedStep()
    return baseArgs({
      selectedStep: st, editingStep: st, openGroupId,
      editState: editStateFor({ pins: st.pins, shapes_l0: st.shapes_l0 as EditState['shapes_l0'] }),
    })
  }
  const badges = (v: FakeViewer) => v.overlays.flatMap((el) => (el.textContent || '').match(/#\d+(?:-\d+)?/g) ?? [])

  it('gives a closed group one badge and no box', async () => {
    const { v } = await mount(editing(null))
    expect(badges(v)).toEqual(['#1'])
    expect(v.overlays.some((el) => el.dataset.groupBox)).toBe(false)
  })

  it('opens and closes a group without drawing the rest of the step again', async () => {
    // Five loose pins above a group of a labelled pin and a rectangle.
    const st = {
      ...stepObj(1),
      pins: [
        ...[0, 1, 2, 3, 4].map((i) => ({ id: `q${i}`, x: 100 + 40 * i, y: 300, shape: 'pin', color: 'red', rotation_deg: 0, label: '', z: 1_000_001 + i, group_id: '' })),
        { id: 'p1', x: 50, y: 60, shape: 'pin', color: 'blue', rotation_deg: 0, label: 'Tumour', z: 1_000_000, group_id: 'g1' },
      ],
      shapes_l0: [{
        id: 's1', kind: 'rect', x: 0, y: 0, w: 10, h: 20, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
        points: [], smoothing: true, label: '', label_position: 'above', z: 0, group_id: 'g1',
      }],
    } as unknown as Step
    const args = (openGroupId: string | null, hl: string[] = []) => baseArgs({
      selectedStep: st, editingStep: st, openGroupId, highlightKeys: hl, hoverKeys: hl,
      editState: editStateFor({ pins: st.pins, shapes_l0: st.shapes_l0 as EditState['shapes_l0'] }),
    })
    const { v, rerender } = await mount(args(null, ['pin:p1']))
    const shownBadges = () => v.shown().map((el) => (el.textContent || '').match(/#\d+(?:-\d+)?/)?.[0] ?? '-')
    // Bottom first: the rectangle (no badge while closed), the pin with the group's number, then #5 … #1.
    expect(shownBadges()).toEqual(['-', '#6', '#5', '#4', '#3', '#2', '#1'])
    const before = v.shown()
    const added = v.overlays.length
    ;(v.viewport as unknown as { getRotation: () => number }).getRotation = () => 30

    rerender(args('g1', ['pin:p1']))
    // Two members get their own numbers, in their places in the stack; the box goes on top.
    expect(v.overlays.length - added).toBe(3)
    expect(shownBadges()).toEqual(['#6-2', '#6-1', '#5', '#4', '#3', '#2', '#1', '-'])
    const now = v.shown()
    expect(now[now.length - 1].dataset.groupBox).toBe('g1')
    expect(now.slice(2, 7)).toEqual(before.slice(2, 7))
    // The pin drawn again is still outlined and glowing, its label turned with the view.
    expect(now[1]).not.toBe(before[1])
    expect(now[1].style.outline).not.toBe('')
    expect(now[1].style.filter).not.toBe('')
    expect(now[1].innerHTML).toContain('rotate(-30deg)')

    rerender(args(null, ['pin:p1']))
    expect(shownBadges()).toEqual(['-', '#6', '#5', '#4', '#3', '#2', '#1'])
    expect(v.shown().some((el) => el.dataset.groupBox)).toBe(false)
    expect(v.overlays.length - added).toBe(5)
  })

  it('draws the whole step on a new viewer when a group opens before it has drawn', async () => {
    // Three loose pins and a group of two.
    const st = {
      ...stepObj(1),
      pins: [
        ...[0, 1, 2].map((i) => ({ id: `q${i}`, x: 100 + 40 * i, y: 300, shape: 'pin', color: 'red', rotation_deg: 0, label: '', z: 1_000_001 + i, group_id: '' })),
        { id: 'p1', x: 50, y: 60, shape: 'pin', color: 'blue', rotation_deg: 0, label: '', z: 1_000_000, group_id: 'g1' },
      ],
      shapes_l0: [{
        id: 's1', kind: 'rect', x: 0, y: 0, w: 10, h: 20, stroke_color: 'red', fill_enabled: false, fill_opacity: 0.2,
        points: [], smoothing: true, label: '', label_position: 'above', z: 0, group_id: 'g1',
      }],
    } as unknown as Step
    const args = (openGroupId: string | null, debugMode = false) => baseArgs({
      selectedStep: st, editingStep: st, openGroupId, debugMode,
      editState: editStateFor({ pins: st.pins, shapes_l0: st.shapes_l0 as EditState['shapes_l0'] }),
    })
    const { rerender } = await mount(args(null))
    // The viewer is built again (debug mode toggled); the new one has not
    // opened yet when the group is opened.
    rerender(args(null, true))
    await waitFor(() => expect(osd.viewers).toHaveLength(2))
    const b = osd.viewers[1]
    rerender(args('g1', true))
    // All five annotations and the box, not the members alone.
    expect(b.shown()).toHaveLength(6)
    expect(b.shown()[5].dataset.groupBox).toBe('g1')
  })

  it('draws the step afresh when its annotations change with the group', async () => {
    const st = groupedStep()
    const args = (openGroupId: string | null, pins = st.pins) => baseArgs({
      selectedStep: st, editingStep: st, openGroupId,
      editState: editStateFor({ pins, shapes_l0: st.shapes_l0 as EditState['shapes_l0'] }),
    })
    const { v, rerender } = await mount(args(null))
    const added = v.overlays.length
    rerender(args('g1', st.pins.map((p) => ({ ...p, label: 'Moved' }))))
    // Both annotations and the box drawn again.
    expect(v.overlays.length - added).toBe(3)
    expect(v.shown()).toHaveLength(3)
    expect(badges({ ...v, overlays: v.shown() }).sort()).toEqual(['#1-1', '#1-2'])
  })

  it('boxes an open group around its members and numbers each', async () => {
    const { v } = await mount(editing('g1'))
    expect(badges(v).sort()).toEqual(['#1-1', '#1-2'])
    const box = v.overlays.filter((el) => el.dataset.groupBox === 'g1')
    expect(box).toHaveLength(1)
    // The box is drawn last, over its members, and lets clicks through.
    expect(v.overlays[v.overlays.length - 1]).toBe(box[0])
    expect(box[0].style.pointerEvents).toBe('none')
  })
})

describe('useTourViewer canvas and list linkage', () => {
  // A pin standing at (100, 100): its head is around (100, 80) on screen.
  const pinned = () => ({
    ...stepObj(1),
    pins: [{ id: 'p1', x: 100, y: 100, shape: 'pin', color: 'red', rotation_deg: 0, label: '', z: 1_000_000, group_id: '' }],
    shapes_l0: [],
  }) as unknown as Step
  const onPickAnnotation = vi.fn()
  function editing(over: Partial<HookArgs> = {}) {
    const st = pinned()
    return baseArgs({
      selectedStep: st, editingStep: st, onPickAnnotation,
      editState: editStateFor({ pins: st.pins }),
      ...over,
    })
  }
  const click = (v: FakeViewer, x: number, y: number, extra: Record<string, unknown> = {}) => {
    v.fire('canvas-press', { position: { x, y } })
    return clicked(v, { position: { x, y }, quick: true, ...extra })
  }

  it('picks the annotation clicked on the edited step', async () => {
    const { v } = await mount(editing())
    act(() => click(v, 100, 82))
    expect(onPickAnnotation).toHaveBeenLastCalledWith('pin:p1', false)
    act(() => click(v, 100, 82, { shift: true }))
    expect(onPickAnnotation).toHaveBeenLastCalledWith('pin:p1', true)
    act(() => click(v, 100, 82, { originalEvent: { metaKey: true } }))
    expect(onPickAnnotation).toHaveBeenLastCalledWith('pin:p1', true)
    act(() => click(v, 400, 400))
    expect(onPickAnnotation).toHaveBeenCalledTimes(3)
  })

  it('adds to the selection on a Ctrl or Shift click read off the browser event', async () => {
    const { v } = await mount(editing())
    act(() => click(v, 100, 82, { originalEvent: { ctrlKey: true } }))
    expect(onPickAnnotation).toHaveBeenLastCalledWith('pin:p1', true)
    act(() => click(v, 100, 82, { originalEvent: { shiftKey: true } }))
    expect(onPickAnnotation).toHaveBeenLastCalledWith('pin:p1', true)
    act(() => click(v, 100, 82, { originalEvent: {} }))
    expect(onPickAnnotation).toHaveBeenLastCalledWith('pin:p1', false)
  })

  it('keeps a click that picks from also acting on the slide, and leaves other clicks alone', async () => {
    const { v } = await mount(editing())
    let picked: Record<string, unknown> = {}
    let missed: Record<string, unknown> = {}
    act(() => { picked = click(v, 100, 82) })
    act(() => { missed = click(v, 400, 400) })
    expect(picked.preventDefaultAction).toBe(true)
    expect(missed.preventDefaultAction).toBe(false)
  })

  it('picks nothing after a pan, while drawing, or on a step only peeked at', async () => {
    const { v, rerender } = await mount(editing())
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 } })
      v.fire('canvas-drag', { position: { x: 100, y: 82 } })
      clicked(v, { position: { x: 100, y: 82 }, quick: false })
    })
    act(() => latest.setAddingShape('rect'))
    act(() => click(v, 100, 82))
    act(() => latest.setAddingShape(null))
    rerender(editing({ selectedStep: stepObj(2) }))
    act(() => click(v, 100, 82))
    expect(onPickAnnotation).not.toHaveBeenCalled()
  })

  it('picks where the annotations are drawn while the view is still moving', async () => {
    const { v } = await mount(editing())
    // Mid-animation the target viewport is elsewhere; overlays are drawn at
    // the current one.
    ;(v.viewport as unknown as { pixelFromPoint: (p: { x: number; y: number }, current?: boolean) => unknown }).pixelFromPoint =
      (p, current) => (current ? p : { x: p.x + 1000, y: p.y })
    act(() => click(v, 100, 82))
    expect(onPickAnnotation).toHaveBeenCalledWith('pin:p1', false)
  })

  it('does not pick under a short drawing drag, which OSD ends before its click', async () => {
    const { v } = await mount(editing())
    act(() => latest.setAddingShape('rect'))
    act(() => {
      v.fire('canvas-press', { position: { x: 92, y: 74 } })
      v.fire('canvas-drag', { position: { x: 96, y: 78 } })
      letGo(v, { position: { x: 96, y: 78 } })
      v.fire('canvas-click', { position: { x: 96, y: 78 }, quick: true })
    })
    expect(latest.addingShape).toBeNull()
    expect(onPickAnnotation).not.toHaveBeenCalled()
    // Out of the drawing mode, the same click picks.
    act(() => click(v, 96, 78))
    expect(onPickAnnotation).toHaveBeenCalledWith('pin:p1', false)
  })

  it('makes a hovered row\'s annotation glow, and only while hovered', async () => {
    const args = editing()
    const { v, rerender } = await mount(args)
    // The latest drawing of the pin (overlays are redrawn on edits).
    const marker = () => [...v.overlays].reverse().find((el) => (el.textContent || '').includes('#1'))!
    const drawn = v.overlays.length
    expect(marker().style.filter).toBe('')
    rerender({ ...args, hoverKeys: ['pin:p1'] })
    expect(marker().style.filter).toContain('drop-shadow')
    // Hovering does not redraw the step.
    expect(v.overlays).toHaveLength(drawn)
    rerender({ ...args, hoverKeys: [] })
    expect(marker().style.filter).toBe('')
    // A redraw (an edit of the annotations) keeps the glow on the hovered row.
    rerender({ ...args, hoverKeys: ['pin:p1'], editState: { ...args.editState!, pins: [...args.editState!.pins] } })
    expect(v.overlays.length).toBeGreaterThan(drawn)
    expect(marker().style.filter).toContain('drop-shadow')
  })

  it('outlines the selected rows\' annotations without redrawing the step', async () => {
    const args = editing()
    const { v, rerender } = await mount(args)
    const marker = () => [...v.overlays].reverse().find((el) => (el.textContent || '').includes('#1'))!
    const drawn = v.overlays.length
    expect(marker().style.outline).toBe('')
    rerender({ ...args, highlightKeys: ['pin:p1'] })
    expect(marker().style.outline).toContain('solid')
    expect(v.overlays).toHaveLength(drawn)
    rerender({ ...args, highlightKeys: [] })
    expect(marker().style.outline).toBe('')
    expect(marker().style.borderRadius).toBe('')
    // A redraw keeps the outline on the selected row.
    rerender({ ...args, highlightKeys: ['pin:p1'], editState: { ...args.editState!, pins: [...args.editState!.pins] } })
    expect(v.overlays.length).toBeGreaterThan(drawn)
    expect(marker().style.outline).toContain('solid')
  })

  it('places labels and badges again once a web font has loaded', async () => {
    const fonts = new EventTarget()
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true })
    try {
      const { v } = await mount(editing())
      const marker = () => [...v.overlays].reverse().find((el) => (el.textContent || '').includes('#1'))!
      const turned = () => [...marker().querySelectorAll<HTMLElement>('*')].some((el) => el.style.transform === 'rotate(-30deg)')
      // The view turned without an update-viewport of its own: only the font
      // event brings the badge round.
      ;(v.viewport as unknown as { getRotation: () => number }).getRotation = () => 30
      expect(turned()).toBe(false)
      act(() => { fonts.dispatchEvent(new Event('loadingdone')) })
      await waitFor(() => expect(turned()).toBe(true))
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts
    }
  })

  it('stops listening for web fonts once the viewer is gone', async () => {
    const fonts = new EventTarget()
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true })
    const raf = vi.spyOn(window, 'requestAnimationFrame')
    try {
      await mount(editing())
      cleanup()
      raf.mockClear()
      fonts.dispatchEvent(new Event('loadingdone'))
      expect(raf).not.toHaveBeenCalled()
    } finally {
      raf.mockRestore()
      delete (document as unknown as { fonts?: unknown }).fonts
    }
  })

  it('redraws the step for its annotations, not for the rest of the edit', async () => {
    const args = editing()
    const { v, rerender } = await mount(args)
    const drawn = v.overlays.length
    // The step's label, description or view typed: nothing on the canvas changes.
    rerender({ ...args, editState: { ...args.editState!, label: 'Renamed', description_md: 'More', fov_um_w: '60' } })
    expect(v.overlays).toHaveLength(drawn)
    // A pin moved: drawn again, where it now is.
    const pins = args.editState!.pins.map((p) => ({ ...p, label: 'Moved' }))
    rerender({ ...args, editState: { ...args.editState!, label: 'Renamed', pins } })
    expect(v.overlays.length).toBeGreaterThan(drawn)
    expect(v.overlays[v.overlays.length - 1].textContent).toContain('Moved')
  })
})

describe('useTourViewer moving annotations', () => {
  // A loose pin at (100, 100), a line from (200, 200) to (220, 240), and a
  // group of two rectangles.
  const rect = (id: string, x: number, z: number) => shape(id, z, { x, y: 300, w: 10, h: 20, group_id: 'g1' })
  const moveStep = () => ({
    ...stepObj(1),
    pins: [pin('p1', 1_000_000, { x: 100, y: 100 })],
    shapes_l0: [
      rect('r1', 300, 0), rect('r2', 330, 1),
      shape('l1', 2, { kind: 'line', x: 200, y: 200, w: 20, h: 40, points: [{ x: 200, y: 200 }, { x: 220, y: 240 }] }),
    ],
  }) as unknown as Step
  const onMoveAnnotations = vi.fn()
  const onPickAnnotation = vi.fn()
  function editing(over: Partial<HookArgs> = {}) {
    const st = moveStep()
    return baseArgs({
      selectedStep: st, editingStep: st, onMoveAnnotations, onPickAnnotation,
      editState: editStateFor({ pins: st.pins, shapes_l0: st.shapes_l0 as EditState['shapes_l0'] }),
      ...over,
    })
  }
  const press = (v: FakeViewer, x: number, y: number) => v.fire('canvas-press', { position: { x, y } })
  const drag = (v: FakeViewer, x: number, y: number) => v.fire('canvas-drag', { position: { x, y } })
  // The end of a drag, then a click.
  const release = (v: FakeViewer, x: number, y: number) => {
    const end = letGo(v, { position: { x, y } })
    v.fire('canvas-click', { position: { x, y }, quick: true })
    return end
  }
  const marker = (v: FakeViewer, badge: string) => v.shown().find((el) => (el.textContent || '').includes(badge))!
  const frame = () => act(() => new Promise<void>((r) => { requestAnimationFrame(() => r()) }))

  it('moves what the mode is armed for from a drag anywhere on the slide, once', async () => {
    const { v } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    expect(latest.moving).toEqual(['pin:p1'])
    let moved: Record<string, unknown> = {}
    let end: Record<string, unknown> = {}
    // Pressed on the line, far from the pin: it is still the pin that moves.
    act(() => { press(v, 210, 220); moved = drag(v, 240, 215); drag(v, 250, 210); end = release(v, 250, 210) })
    expect(onMoveAnnotations.mock.calls).toEqual([[['pin:p1'], 40, -10]])
    // The slide neither pans nor flicks, the click opens no row, the mode is over.
    expect([moved.preventDefaultAction, end.preventDefaultAction]).toEqual([true, true])
    expect(onPickAnnotation).not.toHaveBeenCalled()
    expect(latest.moving).toBeNull()
    // The next drag pans again.
    act(() => { press(v, 100, 100); moved = drag(v, 150, 150); release(v, 150, 150) })
    expect(moved.preventDefaultAction).toBe(false)
    expect(onMoveAnnotations).toHaveBeenCalledTimes(1)
  })

  it('leaves a drag alone when the mode is not armed, also one that starts on an annotation', async () => {
    const { v } = await mount(editing({ highlightKeys: ['pin:p1'] }))
    let ev: Record<string, unknown> = {}
    act(() => { press(v, 100, 100); ev = drag(v, 150, 150); release(v, 150, 150) })
    expect(ev.preventDefaultAction).toBe(false)
    expect(onMoveAnnotations).not.toHaveBeenCalled()
  })

  it('shows the move as it is dragged by placing only those overlays anew', async () => {
    const { v } = await mount(editing())
    const drawn = v.overlays.length
    act(() => latest.setMoving(['shape:l1']))
    act(() => { press(v, 0, 0); drag(v, 10, 10); drag(v, 30, 40) })
    await frame()
    expect(v.at.get(marker(v, '#2'))).toMatchObject({ x: 230, y: 240, width: 20, height: 40 })
    expect(v.overlays).toHaveLength(drawn)
    // One placement for the frame, however many events arrived in it.
    expect(v.updateOverlay).toHaveBeenCalledTimes(1)
  })

  it('says whether a drag is under way: a move, from past the slop to its end', async () => {
    const { v } = await mount(editing())
    const seen: boolean[] = []
    const note = () => seen.push(latest.isDragging())
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 0, 0); drag(v, 3, 0); note(); drag(v, 30, 0); note(); release(v, 30, 0); note() })
    expect(seen).toEqual([false, true, false])
  })

  it.each(['rect', 'freehand', 'line'] as const)('says whether a drag is under way: a %s being drawn', async (kind) => {
    const { v } = await mount(editing())
    const seen: boolean[] = []
    const note = () => seen.push(latest.isDragging())
    act(() => latest.setAddingShape(kind))
    act(() => { note(); press(v, 0, 0); note(); drag(v, 30, 30); note(); release(v, 30, 30); note() })
    expect(seen).toEqual([false, false, true, false])
    // Nor once the mode is left with the shape half drawn.
    act(() => latest.setAddingShape(kind))
    act(() => { press(v, 0, 0); drag(v, 30, 30); latest.setAddingShape(null) })
    expect(latest.isDragging()).toBe(false)
  })

  it('puts a move under way back when the viewer is built again', async () => {
    const args = editing()
    const { v, rerender } = await mount(args)
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 0, 0); drag(v, 60, 10) })
    rerender({ ...args, debugMode: true })
    await waitFor(() => expect(osd.viewers).toHaveLength(2))
    const b = osd.viewers[1]
    act(() => { b.fire('open', {}) })
    expect(b.at.get(marker(b, '#1'))).toMatchObject({ x: 100, y: 100 })
    // The mode is still armed, for the new viewer.
    act(() => { press(b, 0, 0); drag(b, 20, 0); release(b, 20, 0) })
    expect(onMoveAnnotations.mock.calls).toEqual([[['pin:p1'], 20, 0]])
  })

  it('moves a group as its members, its box along with them', async () => {
    const { v } = await mount(editing({ openGroupId: 'g1' }))
    const box = v.overlays.find((el) => el.dataset.groupBox)!
    expect(v.at.get(box)).toMatchObject({ x: 300, width: 40 })
    act(() => latest.setMoving(['group:g1']))
    act(() => { press(v, 0, 0); drag(v, 50, 0) })
    await frame()
    expect(v.at.get(box)).toMatchObject({ x: 350, y: 300, width: 40, height: 20 })
    act(() => { release(v, 50, 0) })
    expect(onMoveAnnotations.mock.calls[0][0].sort()).toEqual(['shape:r1', 'shape:r2'])
  })

  it('stretches the box of a group when one member is moved', async () => {
    const { v } = await mount(editing({ openGroupId: 'g1' }))
    const box = v.overlays.find((el) => el.dataset.groupBox)!
    act(() => latest.setMoving(['shape:r2']))
    act(() => { press(v, 0, 0); drag(v, 50, 0) })
    await frame()
    expect(v.at.get(box)).toMatchObject({ x: 300, width: 90 })
    act(() => { release(v, 50, 0) })
    expect(onMoveAnnotations).toHaveBeenCalledWith(['shape:r2'], 50, 0)
  })

  it('takes a click, or one that wobbles, for no move and stays armed', async () => {
    const { v } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 100, 90); clicked(v, { position: { x: 100, y: 90 }, quick: true }) })
    let ev: Record<string, unknown> = {}
    act(() => { press(v, 100, 90); ev = drag(v, 103, 93); release(v, 103, 93) })
    expect(ev.preventDefaultAction).toBe(true)
    expect(onMoveAnnotations).not.toHaveBeenCalled()
    expect(onPickAnnotation).not.toHaveBeenCalled()
    expect(latest.moving).toEqual(['pin:p1'])
    // Once it has left the spot, it may come back close to it.
    act(() => { press(v, 100, 90); drag(v, 120, 90); drag(v, 102, 90); release(v, 102, 90) })
    expect(onMoveAnnotations).toHaveBeenCalledWith(['pin:p1'], 2, 0)
  })

  it('puts a move back on Escape, and does not pan with the rest of the drag', async () => {
    const { v } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 0, 0); drag(v, 50, 50) })
    await frame()
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 150, y: 150 })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(latest.moving).toBeNull()
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 100, y: 100 })
    let ev: Record<string, unknown> = {}
    let end: Record<string, unknown> = {}
    act(() => { ev = drag(v, 80, 80); end = release(v, 80, 80) })
    expect([ev.preventDefaultAction, end.preventDefaultAction]).toEqual([true, true])
    expect(onMoveAnnotations).not.toHaveBeenCalled()
  })

  it('leaves an Escape that a field or an input method used to them', async () => {
    await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    act(() => {
      const used = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      used.preventDefault()
      window.dispatchEvent(used)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
    })
    expect(latest.moving).toEqual(['pin:p1'])
  })

  it('leaves an Escape that closes a dialog to it, also one gone before the key is seen again', async () => {
    await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'dialog')
    const close = () => dialog.remove()
    document.addEventListener('keydown', close)
    const escape = () => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    try {
      escape()
      expect(document.querySelector('[role="dialog"]')).toBeNull()
      expect(latest.moving).toEqual(['pin:p1'])
      escape()
      expect(latest.moving).toBeNull()
    } finally {
      document.removeEventListener('keydown', close)
      close()
    }
  })

  it('moves nothing by a two-finger tap, which ends as a drag between the fingers', async () => {
    const { v } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    act(() => {
      v.fire('canvas-press', { position: { x: 0, y: 0 }, pointerType: 'touch' })
      v.fire('canvas-drag', { position: { x: 2, y: 0 }, pointerType: 'touch' })
      touchEvent(v, 'pointerdown', false)
      letGo(v, { position: { x: 220, y: 60 }, pointerType: 'touch' })
    })
    expect(onMoveAnnotations).not.toHaveBeenCalled()
    expect(latest.moving).toEqual(['pin:p1'])
  })

  it('keeps a pen\'s move apart from a palm resting on the screen', async () => {
    const { v } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    const pen = (name: string, x: number) => v.fire(name, { position: { x, y: 0 }, pointerType: 'pen' })
    const palm = (name: string, x: number) => v.fire(name, { position: { x, y: 500 }, pointerType: 'touch' })
    let palmDrag: Record<string, unknown> = {}
    act(() => {
      pen('canvas-press', 0); pen('canvas-drag', 20)
      palm('canvas-press', 600); palmDrag = palm('canvas-drag', 620)
    })
    await frame()
    expect(palmDrag.preventDefaultAction).toBe(true)
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 120, y: 100 })
    act(() => {
      touchEvent(v, 'pointerdown', false); palm('canvas-pinch', 630); touchEvent(v, 'pointercancel', true)
      pen('canvas-drag', 40)
      // It lifts: OSD gives it the end of the pen's drag.
      palm('canvas-release', 640); palm('canvas-drag-end', 640)
    })
    await frame()
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 140, y: 100 })
    expect(onMoveAnnotations).not.toHaveBeenCalled()
    // Let go without moving again, the pen gets no drag-end of its own.
    act(() => { pen('canvas-release', 40); v.fire('canvas-click', { position: { x: 40, y: 0 } }) })
    expect(onMoveAnnotations.mock.calls).toEqual([[['pin:p1'], 40, 0]])
    expect(latest.moving).toBeNull()
  })

  it('stops listening for a cancelled pointer with its viewer', async () => {
    const { v, unmount } = await mount(editing())
    const gone = vi.spyOn(v.element, 'removeEventListener')
    const removed = (type: string) => gone.mock.calls.filter(([t]) => t === type).length
    unmount()
    expect([removed('pointerdown'), removed('pointercancel')]).toEqual([1, 1])
  })

  it('puts a move back when it turns into a pinch, still armed for the next drag', async () => {
    const { v } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 0, 0); drag(v, 50, 50) })
    await frame()
    let after: Record<string, unknown> = {}
    act(() => { v.fire('canvas-pinch', {}); after = drag(v, 70, 70); release(v, 70, 70) })
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 100, y: 100 })
    // The fingers still down move the slide.
    expect(after.preventDefaultAction).toBe(false)
    expect(onMoveAnnotations).not.toHaveBeenCalled()
    expect(latest.moving).toEqual(['pin:p1'])
    act(() => { press(v, 0, 0); drag(v, 20, 0); release(v, 20, 0) })
    expect(onMoveAnnotations).toHaveBeenCalledWith(['pin:p1'], 20, 0)
  })

  it('puts a move back when the browser takes the pointer away', async () => {
    const { v } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 0, 0); drag(v, 50, 50) })
    await frame()
    act(() => { v.element.dispatchEvent(new Event('pointercancel')) })
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 100, y: 100 })
    expect(onMoveAnnotations).not.toHaveBeenCalled()
  })

  it('is one mode among the drawing ones: arming one disarms the others', async () => {
    await mount(editing())
    const modes = () => [latest.addingPin, latest.addingShape, latest.moving]
    act(() => latest.setAddingPin(true))
    act(() => latest.setMoving(['pin:p1']))
    expect(modes()).toEqual([false, null, ['pin:p1']])
    act(() => latest.setAddingShape('rect'))
    expect(modes()).toEqual([false, 'rect', null])
    act(() => latest.setMoving(['pin:p1']))
    expect(modes()).toEqual([false, null, ['pin:p1']])
    act(() => latest.setAddingPin(true))
    expect(modes()).toEqual([true, null, null])
  })

  it('makes what it moves glow, rather than the row under the pointer', async () => {
    const { v } = await mount(editing({ hoverKeys: ['shape:l1'] }))
    const glows = () => ['#1', '#2'].map((b) => marker(v, b).style.filter !== '')
    expect(glows()).toEqual([false, true])
    act(() => latest.setMoving(['pin:p1']))
    expect(glows()).toEqual([true, false])
    act(() => latest.setMoving(null))
    expect(glows()).toEqual([false, true])
  })

  it('pans to an annotation out of view, and only then', async () => {
    const { v, rerender } = await mount(editing())
    act(() => latest.setMoving(['pin:p1']))
    expect(v.viewport.panTo).not.toHaveBeenCalled()
    act(() => latest.setMoving(null))
    const far = editing()
    far.editState = { ...far.editState!, pins: [pin('p1', 1_000_000, { x: 5000, y: 100 })] }
    rerender(far)
    act(() => latest.setMoving(['pin:p1']))
    expect(v.viewport.panTo.mock.calls).toEqual([[expect.objectContaining({ x: 5000, y: 100 })]])
  })

  it('ends when what it moves is gone, or another step is shown', async () => {
    const args = editing()
    const { rerender } = await mount(args)
    act(() => latest.setMoving(['pin:p1', 'group:g1']))
    // One of them left: still armed for it.
    rerender({ ...args, editState: { ...args.editState!, pins: [] } })
    expect(latest.moving).toEqual(['pin:p1', 'group:g1'])
    rerender({ ...args, editState: { ...args.editState!, pins: [], shapes_l0: [] } })
    expect(latest.moving).toBeNull()
    rerender(args)
    act(() => latest.setMoving(['pin:p1']))
    rerender({ ...args, selectedStep: stepObj(2) })
    expect(latest.moving).toBeNull()
  })

  it('takes the pin just placed along where the next step added gets it from', async () => {
    const args = editing()
    const { v } = await mount(args)
    act(() => latest.setPendingPin({ x: 100, y: 100 }))
    act(() => latest.setMoving(['shape:l1']))
    act(() => { press(v, 0, 0); drag(v, 30, 5); release(v, 30, 5) })
    expect(latest.pendingPin).toEqual({ x: 100, y: 100 })
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 0, 0); drag(v, 30, 5); release(v, 30, 5) })
    expect(latest.pendingPin).toEqual({ x: 130, y: 105 })
  })

  it('settles a move without drawing the step again, and later edits from there', async () => {
    const args = editing({ openGroupId: 'g1' })
    const { v, rerender } = await mount(args)
    const drawn = v.overlays.length
    const before = v.shown()
    const settled = moveAnnotations(args.editState!.pins, args.editState!.shapes_l0, new Set(['pin:p1', 'shape:l1', 'shape:r2']), 50, 5)
    const editState = { ...args.editState!, ...settled }
    rerender({ ...args, editState })
    // The annotations' overlays are the same ones, elsewhere; only the group's box is new.
    expect(v.shown().slice(0, 4)).toEqual(before.slice(0, 4))
    expect(v.overlays).toHaveLength(drawn + 1)
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 150, y: 105 })
    expect(v.at.get(marker(v, '#2'))).toMatchObject({ x: 250, y: 205, width: 20, height: 40 })
    expect(v.at.get(v.shown()[4])).toMatchObject({ x: 300, y: 300, width: 90, height: 25 })
    // A member drawn anew as the group closes is drawn where it was moved to.
    rerender({ ...args, editState, openGroupId: null })
    expect(v.at.get(marker(v, '#3'))).toMatchObject({ x: 380, y: 305 })
    // Any other change draws the step again.
    const count = v.overlays.length
    rerender({ ...args, openGroupId: null, editState: { ...editState, pins: editState.pins.map((p) => ({ ...p, x: 7, label: 'Nest' })) } })
    expect(v.overlays).toHaveLength(count + 4)
    expect(marker(v, '#1').textContent).toContain('Nest')
  })

  it('keeps a move under way when the step is drawn again', async () => {
    const args = editing()
    const { v, rerender } = await mount(args)
    act(() => latest.setMoving(['pin:p1']))
    act(() => { press(v, 0, 0); drag(v, 50, 50) })
    await frame()
    // A save landed: the same step, as a new object.
    const reloaded = moveStep()
    rerender({ ...args, selectedStep: reloaded, editingStep: reloaded })
    expect(v.at.get(marker(v, '#1'))).toMatchObject({ x: 150, y: 150 })
    act(() => { release(v, 60, 50) })
    expect(onMoveAnnotations).toHaveBeenCalledWith(['pin:p1'], 60, 50)
  })
})

describe('useTourViewer edited-step framing', () => {
  // Mount with no step open, then open step 3 the way the editor does
  // (openEditor resets the applied-view memo before swapping the state in).
  async function openStep3() {
    const args = baseArgs()
    const m = await mount(args)
    const open = { ...args, editingStep: stepObj(3), editState: editStateFor() }
    act(() => latest.resetLastAppliedView())
    m.rerender(open)
    expect(m.v.viewport.fitBounds).toHaveBeenCalledTimes(1)
    return { ...m, open }
  }

  it('frames the step when it is opened, and not again on unrelated re-renders', async () => {
    const { v, rerender, open } = await openStep3()
    // The user pans away, then something hands the editor fresh copies of
    // the same slide and step: "Save as preset" (setSlide({...prev})), a
    // refresh(), or ↑/↓ / delete renumbering the steps (applyStepOrder).
    rerender({ ...open, slide: slideObj(), editingStep: stepObj(3), editState: { ...open.editState } })
    rerender({ ...open, slide: slideObj(), editingStep: { ...stepObj(3), order: 2 } as Step })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(1)
  })

  it('re-frames when the edited view changes or another step is opened', async () => {
    const { v, rerender, open } = await openStep3()
    // Typing a new FOV re-frames live.
    const typed = { ...open, editState: editStateFor({ fov_um_w: '80' }) }
    rerender(typed)
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(2)
    // Opening another step re-frames, even onto the very same view (a
    // duplicated step): openEditor clears the memo first.
    act(() => latest.resetLastAppliedView())
    rerender({ ...typed, editingStep: stepObj(4) })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(3)
  })

  it('re-frames a value that was cleared and then typed again', async () => {
    const { v, rerender, open } = await openStep3()
    // The user pans away, clears the FOV field (nothing to frame yet), then
    // retypes the same value: that is a request to frame it again.
    rerender({ ...open, editState: editStateFor({ fov_um_w: '' }) })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(1)
    rerender({ ...open, editState: editStateFor() })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(2)
    // Likewise through an invalid (non-numeric / non-positive) value.
    rerender({ ...open, editState: editStateFor({ fov_um_h: '0' }) })
    rerender({ ...open, editState: editStateFor() })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(3)
  })

  it("re-frames when the slide's pixel size changes under the same fields", async () => {
    const { v, rerender, open } = await openStep3()
    // A refresh() after the slide's MPP was set or corrected: the field
    // strings are identical, but they now mean a different field of view.
    rerender({ ...open, slide: { ...slideObj(), mpp_x: 0.25, mpp_y: 0.25 } })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(2)
    // Only mpp_y changing leaves stepMpp alone but not the physical -> stored
    // conversion of an anisotropic slide.
    rerender({ ...open, slide: { ...slideObj(), mpp_x: 0.25, mpp_y: 0.5 } })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(3)
    rerender({ ...open, slide: { ...slideObj(), mpp_x: 0.25, mpp_y: 0.5 } })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(3)
  })

  it('leaves the viewport alone when the current view is applied to the step', async () => {
    const { v, rerender, open } = await openStep3()
    const captured = { rotation_deg: '12', fov_um_w: '70', fov_um_h: '60', center_x: '300', center_y: '400' }
    act(() => latest.rememberAppliedView(captured))
    rerender({ ...open, editState: editStateFor(captured) })
    expect(v.viewport.fitBounds).toHaveBeenCalledTimes(1)
  })
})

describe('useTourViewer keeps the slide from being mirrored', () => {
  it("turns OpenSeadragon's f key off on the editor's viewer", async () => {
    const { v } = await mount(baseArgs())
    expect(noFlip.attached).toEqual([v])
    cleanup()
    expect(noFlip.detached).toEqual([v])
  })
})
