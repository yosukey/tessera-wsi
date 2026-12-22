import { useEffect, useRef, useState } from 'react'
import OpenSeadragon from 'openseadragon'
import { DEFAULT_VIEWER_SETTINGS, bearerHeaders, getToken, getViewerSettings, isAbortError, isStaffFromToken, isSziSlide, type Shape, type ShapeKind, type ShapePoint } from '../lib/api'
import { OSD_PREFIX_URL, osdMaxTilesPerFrame, attachHomeResetsRotation, attachNoFlipKey, attachOpenFailed, attachTwoFingerRotate, attachZoomClamp, loadTileSource } from '../lib/osd'
import { useMouseCoords } from './useMouseCoords'
import { attachScaleBar, slidePixelSize } from '../lib/scalebar'
import {
  applyGraphicCounterRotation,
  applyLabelCounterRotation,
  createPinOverlay,
  normalizePinShape,
  pinPlacement,
} from '../lib/tourPins'
import {
  DEFAULT_FILL_OPACITY,
  applyShapeLabelTransformsAll,
  createShapeOverlay,
  freehandBounds,
  freehandStroke,
  normalizeShape,
  resolveShapeColor,
  type FreehandStroke,
  type ShapeOverlay,
} from '../lib/tourShapes'
import { makeShapeId, stepPins, type EditState, type Step } from '../lib/tourEditHelpers'
import { orderAnnotations, nextShapeZ, type OrderedAnnotation } from '../lib/tourLayers'
import { annotationKey, annotationNumbers, expandKeys } from '../lib/tourAnnotationList'
import { groupBounds } from '../lib/tourGroups'
import { hitTestAnnotations } from '../lib/tourHitTest'
import { bracketPoints, snapTo45 } from '../lib/tourBracket'
import { movedOnly } from '../lib/tourMove'
import { captureStepFrame, fovFromPhysical, stepMpp, stepViewportBounds } from '../lib/tourStepView'

type TourLike = { slide_id: number } | null
type SlideLike = { id?: number; public_id?: string; mpp_x?: number; mpp_y?: number; wsi_filename?: string; tile_version?: number | null } | null

interface Args {
  tour: TourLike
  slide: SlideLike
  debugMode: boolean
  selectedStep: Step | null
  editState: EditState | null
  editingStep: Step | null
  onAddPin: (x: number, y: number) => void
  onAddShape: (shape: Shape) => void
  // Annotations picked in the editor's list (annotationKey form), outlined on
  // the canvas while their step is being edited.
  highlightKeys?: readonly string[]
  // The group open in the editor's list: boxed on the canvas, its members
  // numbered one by one ("2-1", "2-2", …) instead of the group's one badge.
  openGroupId?: string | null
  // Annotations under the pointer in the editor's list (annotationKey form),
  // made to glow on the canvas so the row can be told from its neighbours.
  hoverKeys?: readonly string[]
  // A click on an annotation of the edited step (not in a drawing mode):
  // its annotationKey, and whether Shift / Ctrl / ⌘ was held (add to the
  // selection rather than open it).
  onPickAnnotation?: (key: string, additive: boolean) => void
  // A drag in the move mode ended (see setMoving): the annotations moved
  // (annotationKey form, a group as its members) and by how many level-0 px.
  onMoveAnnotations?: (keys: string[], dx: number, dy: number) => void
}

// The box drawn around the open group's members: dotted, in the editor's
// accent, so it reads as a frame of the editor rather than a dashed rectangle
// annotation (rectangles and circles are dashed, in their own colour).
const GROUP_OUTLINE = '2px dotted #4f46e5'

// A line's two ends, or a bracket's four corners, for a drag from `start` to
// `cur`; Shift (`snap`) holds the drag to 45° steps on screen, the viewer
// being turned by `rotationDeg`.
function straightPoints(
  kind: 'line' | 'bracket', start: ShapePoint, cur: ShapePoint, snap: boolean, rotationDeg: number,
): ShapePoint[] {
  const end = snap ? snapTo45(start, cur, rotationDeg) : { x: cur.x, y: cur.y }
  return kind === 'line' ? [{ x: start.x, y: start.y }, end] : bracketPoints(start, end)
}

function isStraightKind(kind: ShapeKind): kind is 'line' | 'bracket' {
  return kind === 'line' || kind === 'bracket'
}

// Whether Shift was held for an OSD pointer event.
function shiftHeld(ev: any): boolean {
  return !!(ev?.shift || ev?.originalEvent?.shiftKey)
}

// Outline of an annotation picked in the editor's list. An outline (not a
// border) so the overlay's size, and with it OSD's placement, stays the same.
const HIGHLIGHT_OUTLINE = '2px solid #059669'

// The glow of an annotation whose row is under the pointer: a filter, so it
// follows a stroke's or a marker's own outline and sits beside the outline
// of a selected one.
const HOVER_FILTER = 'drop-shadow(0 0 2px #f59e0b) drop-shadow(0 0 5px #f59e0b)'

// How far (in screen pixels) the pointer must travel from where it was pressed
// before a drag in the move mode moves anything: OSD's clickDistThreshold. A
// click that wobbles leaves the annotation, and the mode, as they are.
const MOVE_SLOP_PX = 5

// A drag under way in the move mode.
type MoveDrag = {
  // The annotations it moves (annotationKey form).
  keys: string[]
  // The kind of pointer dragging ('mouse', 'touch', 'pen').
  pointer: string
  // Where it was pressed: on screen, and on the slide.
  press: ShapePoint
  start: ShapePoint
  // Whether it has left MOVE_SLOP_PX, and how far it has moved them so far.
  active: boolean
  dx: number
  dy: number
}

// One annotation's overlay, and the parts of it that follow the view.
type AnnotationOverlay = {
  root: HTMLElement
  labelRotator: HTMLElement | null
  graphic: { el: HTMLElement; baseRot: number } | null
  shape: ShapeOverlay | null
}

// Take `item` out of `list`, in place.
function dropFrom<T>(list: T[], item: T | null): void {
  if (item === null) return
  const i = list.indexOf(item)
  if (i >= 0) list.splice(i, 1)
}

// Whether a click asks to add to the selection.
function additiveClick(ev: any): boolean {
  const o = ev?.originalEvent
  return !!(ev?.shift || o?.shiftKey || o?.ctrlKey || o?.metaKey)
}

// How far apart (in level-0 pixels) two consecutive freehand samples must
// be before both are kept. Filters out pointer jitter so the SVG path stays
// compact without losing visible detail. A very long stroke is thinned
// further, on the fly, so it never exceeds the server's per-shape point cap
// (MAX_FREEHAND_POINTS; see freehandStroke in lib/tourShapes).
const FREEHAND_MIN_SPACING_PX = 1.0

// How far (in screen pixels) the pointer may stray from where it was pressed
// and still place a pin on release. Twice OSD's 5 px clickDistThreshold, so a
// pen or a fingertip that wobbles while pressing still counts as a click,
// while any deliberate pan travels well past it.
const PIN_JITTER_PX = 10

// What the edited-step framing reads off the slide besides the fields: the
// stored-unit factor (stepMpp) and the per-axis pixel size the physical ->
// stored FOV conversion uses (fovFromPhysical). Part of the applied-view memo,
// so a refresh that sets or corrects the slide's MPP re-frames the same
// field strings, which now describe a different field of view.
function viewScaleKey(slide: { mpp_x?: number | null; mpp_y?: number | null }): string {
  const px = slidePixelSize(slide)
  return `${stepMpp(slide)}|${px ? `${px.x}x${px.y}` : ''}`
}

export function useTourViewer({
  tour,
  slide,
  debugMode,
  selectedStep,
  editState,
  editingStep,
  onAddPin,
  onAddShape,
  highlightKeys = [],
  openGroupId = null,
  hoverKeys = [],
  onPickAnnotation,
  onMoveAnnotations,
}: Args) {
  const viewerDivRef = useRef<HTMLDivElement | null>(null)
  const scaleBarDivRef = useRef<HTMLDivElement | null>(null)
  const osdRef = useRef<OpenSeadragon.Viewer | null>(null)
  // Viewport captured by the previous OSD instance's cleanup so a same-slide
  // re-init (debug toggle, etc.) restores the user's place. The save MUST
  // happen in cleanup, not at the top of the next effect body: by the time
  // the body runs, React has already invoked the previous cleanup and the
  // viewer has been destroyed, so getBounds() would throw and savedBounds
  // would be lost. Keyed by slideId so a slide-change re-init doesn't bleed
  // the prior slide's viewport onto the new one.
  const savedViewportRef = useRef<{
    slidePublicId: string
    bounds: OpenSeadragon.Rect
    rotation: number
  } | null>(null)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)
  // Whether the press has been dragged since: a shape is being drawn.
  const drawingRef = useRef(false)
  // Latest pointer position of a rect/circle drag, read by the per-frame
  // draft render.
  const dragCurRef = useRef<{ x: number; y: number } | null>(null)
  // Whether Shift is held in that drag (a line / bracket snaps to 45°).
  const dragSnapRef = useRef(false)
  const freehandRef = useRef<FreehandStroke | null>(null)
  // Pending requestAnimationFrame for the draft overlay. Pointer events can
  // arrive several times per frame; collecting points stays per event, but
  // the draft (array copy + bounds + React state + SVG rebuild) is rebuilt at
  // most once per frame.
  const draftRafRef = useRef(0)
  const overlayElsRef = useRef<HTMLElement[]>([])
  const labelRotatorsRef = useRef<HTMLElement[]>([])
  const graphicRotatorsRef = useRef<{ el: HTMLElement; baseRot: number }[]>([])
  const shapeOverlaysRef = useRef<ShapeOverlay[]>([])
  // Each annotation's overlay by annotationKey, and the open group's box.
  const annotationOverlaysRef = useRef(new Map<string, AnnotationOverlay>())
  const groupBoxRef = useRef<HTMLElement | null>(null)
  // The edited step as last drawn (the viewer it is on, its annotations,
  // their badges, and what the drawing was keyed on), so that opening or
  // closing a group changes only that group's overlays (see showOpenGroup).
  const drawnRef = useRef<{
    viewer: OpenSeadragon.Viewer
    deps: readonly unknown[]
    pins: EditState['pins']
    shapes: EditState['shapes_l0']
    numbers: Map<string, string>
  } | null>(null)
  // The in-progress drag draft is tracked separately from the committed
  // overlays so a fast freehand drag (one setDraftShape per frame)
  // doesn't tear down and re-add every existing pin/shape on every frame.
  // clearOverlays() leaves draftOverlayElRef alone; the dedicated effect
  // below adds/removes only that single element on draft changes.
  const draftOverlayElRef = useRef<HTMLElement | null>(null)
  const addingPinRef = useRef(false)
  const addingShapeRef = useRef<ShapeKind | null>(null)
  // The rows the move mode is armed for (see setMoving), the drag it is in,
  // and the frame that drag's next preview waits for.
  const movingRef = useRef<readonly string[] | null>(null)
  const moveDragRef = useRef<MoveDrag | null>(null)
  const moveRafRef = useRef(0)
  // Defaults for newly-drawn shapes. The user edits color / fill / opacity
  // on the per-shape card after creation rather than configuring presets
  // up front, so these stay constant for the lifetime of the editor.
  const SHAPE_DEFAULTS = {
    stroke_color: 'red',
    fill_enabled: false,
    fill_opacity: DEFAULT_FILL_OPACITY,
    // Freehand strokes smooth by default; the per-shape card can turn it off.
    smoothing: true,
  } as const
  const editStateRef = useRef<EditState | null>(null)
  const lastAppliedViewRef = useRef<{ rotation_deg: string; fov_um_w: string; fov_um_h: string; center_x: string; center_y: string; scale: string } | null>(null)
  const onAddPinRef = useRef(onAddPin)
  const onAddShapeRef = useRef(onAddShape)
  const onPickAnnotationRef = useRef(onPickAnnotation)
  const onMoveAnnotationsRef = useRef(onMoveAnnotations)
  // The committed overlays of the step on screen by annotationKey, and
  // whether that step is the edited one (the one a click can pick from).
  const annotationElsRef = useRef(new Map<string, HTMLElement>())
  const pickableRef = useRef(false)
  const hoverKeysRef = useRef<readonly string[]>([])
  const highlightKeysRef = useRef<readonly string[]>([])
  // Whether the step on screen is the one being edited (its badges, glow and
  // highlight show only then).
  const indexShownRef = useRef(false)
  // The overlays now glowing / outlined, so a change touches only those that
  // change rather than every annotation of the step.
  const glowingRef = useRef(new Map<string, HTMLElement>())
  const outlinedRef = useRef(new Map<string, HTMLElement>())

  const [addingPin, setAddingPinState] = useState(false)
  const [addingShape, setAddingShapeState] = useState<ShapeKind | null>(null)
  const [moving, setMovingState] = useState<readonly string[] | null>(null)
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(null)
  const [draftShape, setDraftShape] = useState<Shape | null>(null)
  const [osdGen, setOsdGen] = useState(0)
  // Pointer coordinates are shown only in debug / pin / shape modes; tracking
  // them otherwise would re-render the whole editor on every mouse move.
  const mouseCoords = useMouseCoords(osdRef, debugMode || addingPin || !!addingShape, osdGen)
  // Holds an i18n key (the caller translates it), like ViewerPage /
  // TourViewerPage's loadError.
  const [loadError, setLoadError] = useState<string | null>(null)
  // The admin-configured digital-zoom cap. The editor must honour it so its
  // preview matches what the public viewer enforces; without it OSD falls
  // back to its built-in default (1.1), letting the slide zoom ~10% past
  // native even when the admin set the cap to 1.0 (no digital zoom). Default
  // to the same values the public viewers use until the fetch resolves.
  const [maxZoomPixelRatio, setMaxZoomPixelRatio] = useState(DEFAULT_VIEWER_SETTINGS.max_zoom_pixel_ratio)
  // Advanced OpenSeadragon rendering knobs, admin-tunable (see
  // docs/developer-guide.md "Viewer rendering tuning"). Default to OSD's /
  // the app's defaults until the settings fetch resolves so the editor
  // preview matches the public viewer.
  const [immediateRender, setImmediateRender] = useState(DEFAULT_VIEWER_SETTINGS.immediate_render)
  const [maxImageCacheCount, setMaxImageCacheCount] = useState(DEFAULT_VIEWER_SETTINGS.max_image_cache_count)
  // Whether getViewerSettings() has resolved (or failed) at least once. The
  // OSD-init effect below bakes the three settings above into the viewer at
  // construction and lists them in its dependency array, so building with the
  // defaults and then letting the real settings arrive would destroy and
  // rebuild the freshly built viewer (black flash + duplicate tile fetches).
  // Gate the first build on the settings being known so the viewer is built
  // once, with the real values. Never reset to false — settings are global and
  // load once — so a later slide change doesn't re-gate. Mirrors ViewerPage /
  // TourViewerPage.
  const [viewerSettingsLoaded, setViewerSettingsLoaded] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    getViewerSettings({ signal: ctrl.signal })
      .then((s) => {
        if (typeof s.max_zoom_pixel_ratio === 'number') setMaxZoomPixelRatio(s.max_zoom_pixel_ratio)
        if (typeof s.immediate_render === 'boolean') setImmediateRender(s.immediate_render)
        if (typeof s.max_image_cache_count === 'number') setMaxImageCacheCount(s.max_image_cache_count)
        setViewerSettingsLoaded(true)
      })
      .catch((err) => {
        if (isAbortError(err)) return
        // Keep the defaults if settings can't be fetched, but unblock OSD init
        // so a settings outage doesn't leave the editor canvas unbuilt.
        setViewerSettingsLoaded(true)
      })
    return () => ctrl.abort()
  }, [])

  // Pin-placement, shape-drawing and moving are mutually exclusive canvas
  // modes: a single canvas gesture can't mean both "drop a pin here" and "drag
  // a rectangle". Entering one therefore cancels the others (and any
  // in-progress shape draft) so the toolbars and the canvas can never be
  // armed for two conflicting actions at once.
  function setAddingPin(v: boolean) {
    addingPinRef.current = v
    setAddingPinState(v)
    if (v) {
      addingShapeRef.current = null
      setAddingShapeState(null)
      resetDrag()
      setMoving(null)
    }
  }
  function setAddingShape(v: ShapeKind | null) {
    addingShapeRef.current = v
    setAddingShapeState(v)
    if (v === null) {
      resetDrag()
    } else {
      addingPinRef.current = false
      setAddingPinState(false)
      setMoving(null)
    }
  }

  // Arm the move mode for rows of the editor's list (a group's stands for its
  // members), or leave it (null). The next drag, wherever on the slide it
  // starts, moves those annotations by as much as it travels, and its end
  // leaves the mode: what is moved is settled by the button pressed, never by
  // what lies under the pointer, so neither a pan nor a crowd of annotations
  // can be mistaken for it. Leaving the mode puts a drag under way back.
  function setMoving(keys: readonly string[] | null) {
    dropMoveDrag()
    const next = keys && keys.length > 0 ? keys : null
    if (next === null && movingRef.current === null) return
    movingRef.current = next
    setMovingState(next)
    if (next) {
      addingPinRef.current = false
      setAddingPinState(false)
      addingShapeRef.current = null
      setAddingShapeState(null)
      resetDrag()
      bringIntoView(movingAnnotationKeys())
    }
    applyHover()
  }

  // The annotations the move mode is armed for, as they are now.
  function movingAnnotationKeys(): string[] {
    const state = editStateRef.current
    return movingRef.current && state ? expandKeys(state.pins, state.shapes_l0, movingRef.current) : []
  }

  // Whether a drag is moving or drawing an annotation right now: an edit that the
  // edit state does not show until the drag ends.
  function isDragging(): boolean {
    return moveDragRef.current?.active === true || drawingRef.current
  }

  // Forget the drag under way in the move mode, its annotations put back.
  function dropMoveDrag() {
    cancelMoveFrame()
    const drag = moveDragRef.current
    moveDragRef.current = null
    if (drag?.active) showMovedBy(drag.keys, 0, 0)
  }

  function cancelMoveFrame() {
    if (moveRafRef.current) {
      cancelAnimationFrame(moveRafRef.current)
      moveRafRef.current = 0
    }
  }

  // Show annotations of the edited step `dx`, `dy` level-0 px from where they
  // are stored, and the open group's box around them. Only their overlays are
  // placed anew: a drag redraws nothing until it ends.
  function showMovedBy(keys: readonly string[], dx: number, dy: number) {
    const viewer = osdRef.current
    const state = editStateRef.current
    if (!viewer || !state) return
    const moved = new Set(keys)
    const box = groupBoxRef.current
    const members: OrderedAnnotation[] = []
    for (const stored of orderAnnotations(state.pins, state.shapes_l0)) {
      const key = annotationKey(stored.kind, stored.item.id)
      let entry = stored
      if (moved.has(key)) {
        entry = { ...stored, item: { ...stored.item, x: stored.item.x + dx, y: stored.item.y + dy } } as OrderedAnnotation
        const overlay = annotationOverlaysRef.current.get(key)
        if (overlay) viewer.updateOverlay(overlay.root, overlayLocation(viewer, entry))
      }
      if (box && entry.item.group_id === box.dataset.groupBox) members.push(entry)
    }
    const bounds = box && groupBounds(members)
    if (box && bounds) viewer.updateOverlay(box, viewportRect(viewer, bounds))
  }

  // Pan to annotations that are out of view (their row was found in the list),
  // so that what is about to be moved can be seen.
  function bringIntoView(keys: readonly string[]) {
    const viewer = osdRef.current
    const state = editStateRef.current
    if (!viewer || !state) return
    const wanted = new Set(keys)
    const box = groupBounds(orderAnnotations(state.pins, state.shapes_l0)
      .filter((e) => wanted.has(annotationKey(e.kind, e.item.id))))
    if (!box) return
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) =>
      viewer.viewport.pixelFromPoint(viewer.viewport.imageToViewportCoordinates(
        new OpenSeadragon.Point(box.x + i * box.w, box.y + j * box.h),
      )))
    const size = viewer.viewport.getContainerSize()
    const outside = corners.every((c) => c.x < 0) || corners.every((c) => c.x > size.x)
      || corners.every((c) => c.y < 0) || corners.every((c) => c.y > size.y)
    if (!outside) return
    viewer.viewport.panTo(viewer.viewport.imageToViewportCoordinates(
      new OpenSeadragon.Point(box.x + box.w / 2, box.y + box.h / 2),
    ))
  }

  // Drop any in-progress drag: its refs, the queued draft frame (which would
  // otherwise re-set the draft after this clears it) and the draft itself.
  function resetDrag() {
    drawingRef.current = false
    if (draftRafRef.current) {
      cancelAnimationFrame(draftRafRef.current)
      draftRafRef.current = 0
    }
    dragStartRef.current = null
    dragCurRef.current = null
    freehandRef.current = null
    setDraftShape(null)
  }

  // Rebuild the draft from the drag refs on the next animation frame,
  // coalescing however many pointer events arrived in between.
  function scheduleDraftRender() {
    if (draftRafRef.current) return
    draftRafRef.current = requestAnimationFrame(() => {
      draftRafRef.current = 0
      const kind = addingShapeRef.current
      const start = dragStartRef.current
      if (!kind || !start) return
      if (kind === 'freehand') {
        const pts = freehandRef.current?.points() ?? []
        if (pts.length >= 2) setDraftShape(buildDraftFromPoints(pts))
        return
      }
      const cur = dragCurRef.current
      if (!cur) return
      if (isStraightKind(kind)) {
        const rotation = osdRef.current?.viewport.getRotation() || 0
        setDraftShape(buildDraftFromPoints(straightPoints(kind, start, cur, dragSnapRef.current, rotation), kind))
        return
      }
      const box = boxFromDrag(kind, start, cur)
      if (box.w <= 0 || box.h <= 0) return
      setDraftShape(buildDraftFromBox(kind, box.x, box.y, box.w, box.h))
    })
  }

  useEffect(() => { addingPinRef.current = addingPin }, [addingPin])
  useEffect(() => { addingShapeRef.current = addingShape }, [addingShape])
  useEffect(() => { editStateRef.current = editState }, [editState])
  useEffect(() => { onAddPinRef.current = onAddPin }, [onAddPin])
  useEffect(() => { onAddShapeRef.current = onAddShape }, [onAddShape])
  useEffect(() => { onPickAnnotationRef.current = onPickAnnotation }, [onPickAnnotation])
  useEffect(() => { onMoveAnnotationsRef.current = onMoveAnnotations }, [onMoveAnnotations])

  function clearOverlays() {
    const viewer = osdRef.current
    if (!viewer) return
    overlayElsRef.current.forEach((el) => {
      try { viewer.removeOverlay(el) } catch {}
    })
    overlayElsRef.current = []
    labelRotatorsRef.current = []
    graphicRotatorsRef.current = []
    shapeOverlaysRef.current = []
    annotationElsRef.current = new Map()
    annotationOverlaysRef.current = new Map()
    groupBoxRef.current = null
    drawnRef.current = null
    glowingRef.current = new Map()
    outlinedRef.current = new Map()
  }

  // Bring a style to the overlays of `keys`, and take it off the others that
  // have it (`marked`). Only the overlays that change are touched.
  function markOverlays(
    marked: Map<string, HTMLElement>,
    keys: Iterable<string>,
    put: (el: HTMLElement, key: string) => void,
    take: (el: HTMLElement, key: string) => void,
  ) {
    const want = new Set(keys)
    marked.forEach((el, key) => {
      if (want.has(key) && annotationElsRef.current.get(key) === el) return
      take(el, key)
      marked.delete(key)
    })
    want.forEach((key) => {
      const el = annotationElsRef.current.get(key)
      if (!el || marked.get(key) === el) return
      put(el, key)
      marked.set(key, el)
    })
  }

  // Make the rows under the pointer glow (see HOVER_FILTER), and only them; in
  // the move mode, what it moves instead.
  function applyHover() {
    const keys = movingRef.current ? movingAnnotationKeys() : hoverKeysRef.current
    markOverlays(
      glowingRef.current,
      indexShownRef.current ? keys : [],
      (el) => { el.style.filter = HOVER_FILTER },
      (el) => { el.style.filter = '' },
    )
  }

  // Outline the selected rows' annotations, and only them.
  function applyHighlight() {
    markOverlays(
      outlinedRef.current,
      indexShownRef.current ? highlightKeysRef.current : [],
      (el, key) => {
        el.style.outline = HIGHLIGHT_OUTLINE
        if (key.startsWith('pin:')) {
          el.style.outlineOffset = '3px'
          el.style.borderRadius = '4px'
        } else {
          el.style.outlineOffset = '4px'
        }
      },
      (el, key) => {
        el.style.outline = ''
        el.style.outlineOffset = ''
        if (key.startsWith('pin:')) el.style.borderRadius = ''
      },
    )
  }

  // Counter-rotate every pin label so it stays horizontal regardless of
  // slide rotation, and re-position shape labels/badges against each
  // shape's current rotated AABB. Called both right after rendering and on
  // every viewport update so positions track rotation AND zoom.
  function applyAllLabelCounterRotations() {
    const viewer = osdRef.current
    if (!viewer) return
    const rot = viewer.viewport.getRotation() || 0
    for (const el of labelRotatorsRef.current) {
      applyLabelCounterRotation(el, rot)
    }
    for (const { el, baseRot } of graphicRotatorsRef.current) {
      applyGraphicCounterRotation(el, baseRot, rot)
    }
    applyShapeLabelTransformsAll(shapeOverlaysRef.current, rot)
  }

  function renderStepAnnotations(
    step: Step | null,
    localEdit?: EditState | null,
    openGroup: string | null = null,
  ) {
    const viewer = osdRef.current
    indexShownRef.current = false
    // Nothing drawn now: a group opened next must draw the step, not only
    // the group (on a viewer built since, the record would be another's).
    drawnRef.current = null
    if (!viewer) return
    // Clear first, unconditionally: when the selected step becomes null (e.g.
    // the admin deletes the currently-selected step) the caller re-runs this
    // with step === null, and it must wipe the previous step's pins/shapes
    // rather than leaving them on the canvas as ghosts of a deleted step.
    clearOverlays()
    if (!step) return

    // Show the on-canvas index badge (#1, #2, …) only while editing this
    // step, since that's when the side list exists to cross-reference. The
    // number is the annotation's row in that list (lib/tourAnnotationList).
    const showIndex = !!localEdit
    indexShownRef.current = showIndex
    const pins = localEdit ? localEdit.pins : stepPins(step)
    const shapes = localEdit ? localEdit.shapes_l0 : (step.shapes_l0 || []).map(normalizeShape)
    const numbers = showIndex ? annotationNumbers(pins, shapes, openGroup) : null
    // Add bottom → top in the shared z order. OSD stacks overlays by DOM
    // insertion order (each overlay is wrapped in an absolutely-positioned
    // .openseadragon-overlay-wrapper with no z-index), so adding in z order IS
    // what sets the stacking — pins default above shapes and explicit
    // reordering is honoured. This effect re-runs (clearOverlays + re-add) on
    // any pin/shape/z change, so the insertion order always tracks the current
    // z order.
    orderAnnotations(pins, shapes).forEach((entry) => {
      const key = annotationKey(entry.kind, entry.item.id)
      addAnnotationOverlay(viewer, key, entry, numbers?.get(key) ?? null)
    })
    if (numbers) {
      drawGroupBox(viewer, pins, shapes, openGroup)
      drawnRef.current = { viewer, deps: [], pins, shapes, numbers }
    }

    applyAllLabelCounterRotations()
    applyHover()
    applyHighlight()
    // Drawn again in the middle of a move (a save landed): keep it moved.
    const drag = moveDragRef.current
    if (drag?.active && showIndex) showMovedBy(drag.keys, drag.dx, drag.dy)
  }

  function viewportRect(viewer: OpenSeadragon.Viewer, box: { x: number; y: number; w: number; h: number }): OpenSeadragon.Rect {
    return viewer.viewport.imageToViewportRectangle(new OpenSeadragon.Rect(box.x, box.y, box.w, box.h))
  }

  // Where an annotation's overlay goes: a pin at its point, a shape on its box.
  function overlayLocation(viewer: OpenSeadragon.Viewer, entry: OrderedAnnotation): OpenSeadragon.Point | OpenSeadragon.Rect {
    return entry.kind === 'pin'
      ? viewer.viewport.imageToViewportCoordinates(new OpenSeadragon.Point(entry.item.x, entry.item.y))
      : viewportRect(viewer, entry.item)
  }

  // Add one annotation's overlay, on top of the others, and record it.
  function addAnnotationOverlay(
    viewer: OpenSeadragon.Viewer,
    key: string,
    entry: OrderedAnnotation,
    badge: string | null,
  ): AnnotationOverlay {
    let added: AnnotationOverlay
    if (entry.kind === 'pin') {
      const p = entry.item
      const shape = normalizePinShape(p.shape)
      const overlay = createPinOverlay(shape, p.color, p.rotation_deg, p.label, badge)
      // A pin's size is fixed (its root has a set width and height; label
      // and badge hang outside it): OSD need not measure it on every frame,
      // a read that, between the other overlays' writes, forced a layout per
      // pin per frame.
      viewer.addOverlay({ element: overlay.root, location: overlayLocation(viewer, entry), placement: pinPlacement(shape), checkResize: false })
      added = {
        root: overlay.root,
        labelRotator: overlay.labelRotator,
        graphic: overlay.graphicRotator ? { el: overlay.graphicRotator, baseRot: overlay.graphicBaseRotation } : null,
        shape: null,
      }
    } else {
      const sh = entry.item
      const overlay = createShapeOverlay(sh, badge)
      viewer.addOverlay({ element: overlay.root, location: overlayLocation(viewer, entry) })
      added = { root: overlay.root, labelRotator: null, graphic: null, shape: overlay.labelRotator ? overlay : null }
    }
    overlayElsRef.current.push(added.root)
    annotationElsRef.current.set(key, added.root)
    annotationOverlaysRef.current.set(key, added)
    if (added.labelRotator) labelRotatorsRef.current.push(added.labelRotator)
    if (added.graphic) graphicRotatorsRef.current.push(added.graphic)
    if (added.shape) shapeOverlaysRef.current.push(added.shape)
    return added
  }

  // Rebuild one annotation's overlay (for a new badge) where the old one sat
  // in the stack: OSD stacks overlays by DOM order and adds at the top.
  function replaceAnnotationOverlay(
    viewer: OpenSeadragon.Viewer,
    key: string,
    entry: OrderedAnnotation,
    badge: string | null,
  ): AnnotationOverlay {
    const old = annotationOverlaysRef.current.get(key)!
    const added = addAnnotationOverlay(viewer, key, entry, badge)
    const oldWrap = old.root.parentElement
    const newWrap = added.root.parentElement
    if (oldWrap && newWrap && oldWrap.parentElement && oldWrap.parentElement === newWrap.parentElement) {
      oldWrap.parentElement.insertBefore(newWrap, oldWrap)
    }
    try { viewer.removeOverlay(old.root) } catch {}
    dropFrom(overlayElsRef.current, old.root)
    dropFrom(labelRotatorsRef.current, old.labelRotator)
    dropFrom(graphicRotatorsRef.current, old.graphic)
    dropFrom(shapeOverlaysRef.current, old.shape)
    return added
  }

  // The open group's box, around all its members, above them; none when no
  // group is open.
  function drawGroupBox(
    viewer: OpenSeadragon.Viewer,
    pins: EditState['pins'],
    shapes: EditState['shapes_l0'],
    openGroup: string | null,
  ) {
    const old = groupBoxRef.current
    if (old) {
      try { viewer.removeOverlay(old) } catch {}
      dropFrom(overlayElsRef.current, old)
      groupBoxRef.current = null
    }
    if (!openGroup) return
    const members = orderAnnotations(pins, shapes).filter((e) => e.item.group_id === openGroup)
    const box = groupBounds(members)
    if (!box) return
    const el = document.createElement('div')
    el.style.outline = GROUP_OUTLINE
    el.style.outlineOffset = '10px'
    el.style.borderRadius = '6px'
    el.style.pointerEvents = 'none'
    el.dataset.groupBox = openGroup
    viewer.addOverlay({ element: el, location: viewportRect(viewer, box) })
    overlayElsRef.current.push(el)
    groupBoxRef.current = el
  }

  // Open or close a group on the edited step as it is drawn: only the
  // overlays whose badge changes (the members of the group closed and of the
  // group opened) are rebuilt, and the box moves. Redrawing the step instead
  // rebuilt every overlay, and OSD measures each one it adds: seconds, at a
  // thousand pins and a thousand shapes. False when nothing is drawn to
  // change.
  function showOpenGroup(openGroup: string | null): boolean {
    const viewer = osdRef.current
    const drawn = drawnRef.current
    // Drawn on this viewer: one built since has none of these overlays.
    if (!viewer || !drawn || drawn.viewer !== viewer) return false
    const numbers = annotationNumbers(drawn.pins, drawn.shapes, openGroup)
    const changed = orderAnnotations(drawn.pins, drawn.shapes).filter((entry) => {
      const key = annotationKey(entry.kind, entry.item.id)
      return (numbers.get(key) ?? null) !== (drawn.numbers.get(key) ?? null)
    })
    if (changed.some((e) => !annotationOverlaysRef.current.has(annotationKey(e.kind, e.item.id)))) return false
    const rot = viewer.viewport.getRotation() || 0
    const placed: ShapeOverlay[] = []
    for (const entry of changed) {
      const key = annotationKey(entry.kind, entry.item.id)
      const added = replaceAnnotationOverlay(viewer, key, entry, numbers.get(key) ?? null)
      if (added.labelRotator) applyLabelCounterRotation(added.labelRotator, rot)
      if (added.graphic) applyGraphicCounterRotation(added.graphic.el, added.graphic.baseRot, rot)
      if (added.shape) placed.push(added.shape)
    }
    applyShapeLabelTransformsAll(placed, rot)
    drawGroupBox(viewer, drawn.pins, drawn.shapes, openGroup)
    drawn.numbers = numbers
    applyHover()
    applyHighlight()
    return true
  }

  // Turn a press point + current pointer into the shape's bounding box.
  // Rect uses the two points as opposite corners (press = one vertex, release
  // = the diagonal vertex). Circle uses the press point as the CENTRE and the
  // pointer distance as the radius, so the drawn outline follows the cursor —
  // the two-corner box would instead inscribe the circle inside an invisible
  // rectangle whose corners lie outside the circle, making placement hard.
  function boxFromDrag(
    kind: ShapeKind,
    start: { x: number; y: number },
    cur: { x: number; y: number },
  ): { x: number; y: number; w: number; h: number } {
    if (kind === 'circle') {
      const r = Math.hypot(cur.x - start.x, cur.y - start.y)
      return { x: start.x - r, y: start.y - r, w: 2 * r, h: 2 * r }
    }
    return {
      x: Math.min(start.x, cur.x),
      y: Math.min(start.y, cur.y),
      w: Math.abs(cur.x - start.x),
      h: Math.abs(cur.y - start.y),
    }
  }

  function buildDraftFromBox(kind: ShapeKind, x: number, y: number, w: number, h: number): Shape {
    return {
      id: 'draft',
      kind,
      x, y, w, h,
      stroke_color: SHAPE_DEFAULTS.stroke_color,
      fill_enabled: SHAPE_DEFAULTS.fill_enabled,
      fill_opacity: SHAPE_DEFAULTS.fill_opacity,
      points: [],
      smoothing: SHAPE_DEFAULTS.smoothing,
      label: '',
      label_position: 'above',
      z: 0,
      group_id: '',
    }
  }

  // `points` must be a fresh array (FreehandStroke.points() returns one): it
  // becomes the draft state as-is.
  function buildDraftFromPoints(points: ShapePoint[], kind: ShapeKind = 'freehand'): Shape {
    const bb = freehandBounds(points)
    return {
      id: 'draft',
      kind,
      x: bb.x, y: bb.y, w: bb.w, h: bb.h,
      stroke_color: SHAPE_DEFAULTS.stroke_color,
      fill_enabled: SHAPE_DEFAULTS.fill_enabled,
      fill_opacity: SHAPE_DEFAULTS.fill_opacity,
      points,
      smoothing: SHAPE_DEFAULTS.smoothing,
      label: '',
      label_position: 'above',
      z: 0,
      group_id: '',
    }
  }

  // OSD lifecycle: (re)create viewer when tour, debugMode, or the slide's
  // SZI status changes. The slide format must be known before constructing
  // the viewer because SZI requires an async tile-source factory call.
  const isSzi = isSziSlide(slide as any)
  useEffect(() => {
    if (!tour || !viewerDivRef.current) return
    if (!slide) return
    // Wait for the real viewer settings before the first build so the viewer
    // isn't constructed with the default max_zoom_pixel_ratio / immediate_render
    // / max_image_cache_count and then torn down + rebuilt when they resolve.
    if (!viewerSettingsLoaded) return
    // Tiles are addressed by the slide's public_id token (never the numeric id).
    const slidePublicId = slide.public_id ?? ''
    let cancelled = false

    // The tour editor is admin-only and previews drafts; pass the admin
    // bearer token so the /dzi/ publish gate accepts the tile fetches.
    const adminToken = isStaffFromToken() ? getToken() : null
    const ajaxHeaders = adminToken ? bearerHeaders(adminToken) : undefined
    // The WSI generation versions every tile URL (see lib/tileUrl); it is in
    // the deps below so a replaced slide re-opens on its new URLs.
    const tileVersion = slide.tile_version
    let cleanup: (() => void) | null = null
    ;(async () => {
      const result = await loadTileSource(slidePublicId, isSzi, ajaxHeaders, tileVersion)
      if (!result.ok) {
        // Surface the failure so the editor shows a banner instead of a
        // silent black canvas. Mirrors ViewerPage / TourViewerPage handling.
        if (!cancelled) {
          setLoadError(
            result.reason === 'szi-plugin-missing'
              ? 'viewer.sziPluginMissing'
              : 'viewer.sziOpenFailed'
          )
        }
        return
      }
      if (cancelled || !viewerDivRef.current) return
      setLoadError(null)
      const v = OpenSeadragon({
        element: viewerDivRef.current,
        prefixUrl: OSD_PREFIX_URL,
        tileSources: result.tileSource,
        showRotationControl: true,
        showNavigator: true,
        // Honour the admin's configured digital-zoom cap so the editor
        // preview matches the public viewer. Omitting this lets OSD use its
        // 1.1 default and zoom past native even when the cap is 1.0.
        maxZoomPixelRatio,
        // Fetch display-resolution tiles first, skipping in-between levels
        // (see ViewerPage for the trade-off). Admin-tunable via Advanced
        // rendering settings (default true).
        immediateRender,
        maxImageCacheCount,
        maxTilesPerFrame: osdMaxTilesPerFrame(),
        gestureSettingsMouse: { clickToZoom: false },
        // Rotation is handled by attachTwoFingerRotate, not OSD's
        // distance-gated pinchRotate (see the helper for why).
        ...(ajaxHeaders ? { loadTilesWithAjax: true, ajaxHeaders } : {}),
        debugMode,
      })
      osdRef.current = v
      // A DZI descriptor that fails to load gets the editor's translated
      // banner instead of OSD's raw English message (see attachOpenFailed).
      const detachOpenFailed = attachOpenFailed(v, () => setLoadError('viewer.slideLoadFailed'))
      v.addOnceHandler('open', () => {
        // Restore viewport from the previous OSD instance for THIS slide.
        // The slideId tag guards against bleeding slide A's viewport onto
        // slide B (different image coordinate spaces).
        const saved = savedViewportRef.current
        if (saved && saved.slidePublicId === slidePublicId) {
          try {
            v.viewport.setRotation(saved.rotation)
            v.viewport.fitBounds(saved.bounds, true)
          } catch {}
        }
        savedViewportRef.current = null
        setOsdGen((g) => g + 1)
      })

      // Pin placement tells a click from a gesture by what happened since the
      // press. OSD raises canvas-click on EVERY release over the canvas,
      // including the end of a drag-pan and the last finger lifting after a
      // pinch, so placing on any click would drop the pin wherever a pan ended.
      // OSD's own `quick` flag is no substitute: it also needs the release
      // within 300 ms and 5 px of the press, which rejects a deliberate slow
      // click, a short touch-hold, or a pen that wobbles a few pixels — with
      // no feedback — while a quick two-finger tap can still pass. Instead:
      // a press starts a candidate click; a drag past PIN_JITTER_PX from the
      // press, a pinch, or a second pointer landing cancels it. A cancelled
      // release leaves pin mode armed, so the click that follows places it.
      let pressPos: { x: number; y: number } | null = null
      let gestureMoved = false
      // Whether the press began a drawing drag. OSD raises canvas-drag-end,
      // which leaves the drawing mode, before the canvas-click of a short
      // drag: that click must not also pick what lies under it.
      let pressDrew = false
      // Whether the press began in the move mode: its drag never pans, not
      // even once the move is called off (Escape), until a pinch takes over.
      let pressMoves = false
      v.addHandler('canvas-press', (ev: any) => {
        pressPos = { x: ev.position.x, y: ev.position.y }
        gestureMoved = false
        // Only the edited step's annotations, and only while it is on screen.
        pressMoves = movingRef.current !== null && pickableRef.current
        pressDrew = !!addingShapeRef.current || pressMoves
      })
      v.addHandler('canvas-drag', (ev: any) => {
        if (gestureMoved) return
        // canvas-drag fires on every move while pressed, even 1 px.
        if (!pressPos || Math.hypot(ev.position.x - pressPos.x, ev.position.y - pressPos.y) > PIN_JITTER_PX) {
          gestureMoved = true
        }
      })
      v.addHandler('canvas-pinch', () => { gestureMoved = true })
      // Whether a move is under way by another kind of pointer than `type`: a
      // palm resting on the screen is no part of the pen's drag.
      const moveIsOfAnother = (type: string) => moveDragRef.current?.active === true && moveDragRef.current.pointer !== type
      // canvas-press only fires for the first contact and canvas-pinch only
      // once the fingers move, so a two-finger tap is caught at the second
      // pointer's own pointerdown (capture phase on the container, so it is
      // seen before OSD's canvas tracker handles it).
      const onPointerDown = (e: Event) => {
        const { isPrimary, pointerType } = e as PointerEvent
        if (isPrimary !== false) return
        gestureMoved = true
        // Nor does it move anything: OSD would end it as a drag from the first
        // finger to the second.
        if (!moveIsOfAnother(pointerType)) {
          pressMoves = false
          dropMoveDrag()
        }
      }
      v.element.addEventListener('pointerdown', onPointerDown, true)
      // A gesture the browser takes over (a system gesture, a palm on the
      // screen) ends in a pointercancel, after which OSD raises neither a
      // drag-end nor a release: put a move under way back then.
      const onPointerCancel = (e: Event) => {
        if (!moveIsOfAnother((e as PointerEvent).pointerType)) dropMoveDrag()
      }
      v.element.addEventListener('pointercancel', onPointerCancel, true)
      const detachPinGesture = () => {
        v.element.removeEventListener('pointerdown', onPointerDown, true)
        v.element.removeEventListener('pointercancel', onPointerCancel, true)
      }

      v.addHandler('canvas-click', (ev: any) => {
        const isClick = pressPos !== null && !gestureMoved
        pressPos = null
        // Nor does a click in the move mode zoom (OSD's default for a pen's).
        if (pressMoves) ev.preventDefaultAction = true
        if (!isClick) return
        if (!addingPinRef.current) {
          // Outside the drawing modes a click on an annotation of the edited
          // step picks it (the list opens its row); elsewhere it does nothing.
          const state = editStateRef.current
          const pick = onPickAnnotationRef.current
          if (addingShapeRef.current || pressDrew || !pick || !state || !pickableRef.current) return
          // Where the annotations are drawn now (mid-animation too), as OSD
          // places overlays: the current viewport, not the target one.
          const toScreen = (p: ShapePoint) =>
            v.viewport.pixelFromPoint(v.viewport.imageToViewportCoordinates(new OpenSeadragon.Point(p.x, p.y)), true)
          const key = hitTestAnnotations(state.pins, state.shapes_l0, ev.position, toScreen)
          if (!key) return
          pick(key, additiveClick(ev))
          ev.preventDefaultAction = true
          return
        }
        const webPoint = ev.position
        const viewportPoint = v.viewport.pointFromPixel(webPoint)
        const imgPoint = v.viewport.viewportToImageCoordinates(viewportPoint)
        onAddPinRef.current(imgPoint.x, imgPoint.y)
        setPendingPin({ x: imgPoint.x, y: imgPoint.y })
        setAddingPin(false)
        ev.preventDefaultAction = true
      })

      // The move mode (see setMoving): press anywhere, drag, let go.
      const slidePoint = (position: OpenSeadragon.Point): ShapePoint => {
        const p = v.viewport.viewportToImageCoordinates(v.viewport.pointFromPixel(position))
        return { x: p.x, y: p.y }
      }
      // Follow the pointer to `position`; false while it is within the slop.
      const followMove = (drag: MoveDrag, position: OpenSeadragon.Point): boolean => {
        if (!drag.active && Math.hypot(position.x - drag.press.x, position.y - drag.press.y) <= MOVE_SLOP_PX) return false
        const p = slidePoint(position)
        drag.active = true
        drag.dx = p.x - drag.start.x
        drag.dy = p.y - drag.start.y
        return true
      }
      v.addHandler('canvas-press', (ev: any) => {
        if (moveIsOfAnother(ev.pointerType)) return
        dropMoveDrag()
        const keys = pressMoves ? movingAnnotationKeys() : []
        if (keys.length === 0) return
        moveDragRef.current = {
          keys,
          pointer: ev.pointerType,
          press: { x: ev.position.x, y: ev.position.y },
          start: slidePoint(ev.position),
          active: false, dx: 0, dy: 0,
        }
      })
      v.addHandler('canvas-drag', (ev: any) => {
        if (!pressMoves) return
        ev.preventDefaultAction = true
        const drag = moveDragRef.current
        // Placed at most once per frame, however many events arrive in it.
        if (!drag || drag.pointer !== ev.pointerType || !followMove(drag, ev.position) || moveRafRef.current) return
        moveRafRef.current = requestAnimationFrame(() => {
          moveRafRef.current = 0
          const d = moveDragRef.current
          if (d) showMovedBy(d.keys, d.dx, d.dy)
        })
      })
      // A second finger makes it a pinch-zoom, as when drawing (below): the
      // move is put back, the mode stays armed, the fingers move the slide.
      v.addHandler('canvas-pinch', (ev: any) => {
        if (moveIsOfAnother(ev.pointerType)) return
        pressMoves = false
        dropMoveDrag()
      })
      v.addHandler('canvas-drag-end', (ev: any) => {
        if (!pressMoves) return
        ev.preventDefaultAction = true
        if (moveIsOfAnother(ev.pointerType)) return
        const drag = moveDragRef.current
        if (!drag || !followMove(drag, ev.position)) {
          dropMoveDrag()
          return
        }
        cancelMoveFrame()
        moveDragRef.current = null
        const { keys, dx, dy } = drag
        // Where the pointer let go, until the step is drawn again with them.
        showMovedBy(keys, dx, dy)
        const movedPins = (editStateRef.current?.pins ?? []).filter((p) => keys.includes(annotationKey('pin', p.id)))
        setMoving(null)
        onMoveAnnotationsRef.current?.(keys, dx, dy)
        // The pin just placed also seeds the next step added: that goes along.
        setPendingPin((prev) => (prev && movedPins.some((p) => p.x === prev.x && p.y === prev.y)
          ? { x: prev.x + dx, y: prev.y + dy }
          : prev))
      })

      v.addHandler('canvas-press', (ev: any) => {
        const kind = addingShapeRef.current
        if (!kind) return
        const viewportPoint = v.viewport.pointFromPixel(ev.position)
        const imgPoint = v.viewport.viewportToImageCoordinates(viewportPoint)
        dragStartRef.current = { x: imgPoint.x, y: imgPoint.y }
        drawingRef.current = false
        dragCurRef.current = null
        dragSnapRef.current = shiftHeld(ev)
        freehandRef.current = kind === 'freehand'
          ? freehandStroke({ x: imgPoint.x, y: imgPoint.y }, FREEHAND_MIN_SPACING_PX)
          : null
        ev.preventDefaultAction = true
      })

      v.addHandler('canvas-drag', (ev: any) => {
        const kind = addingShapeRef.current
        if (!kind || !dragStartRef.current) return
        drawingRef.current = true
        const viewportPoint = v.viewport.pointFromPixel(ev.position)
        const imgPoint = v.viewport.viewportToImageCoordinates(viewportPoint)
        if (kind === 'freehand') {
          // Sample on every event (so no pointer movement is lost), render per
          // frame. The stroke object enforces the point cap without cutting
          // the curve short, so the draft is exactly what drag-end commits.
          if (freehandRef.current?.add({ x: imgPoint.x, y: imgPoint.y })) scheduleDraftRender()
        } else {
          dragCurRef.current = { x: imgPoint.x, y: imgPoint.y }
          dragSnapRef.current = shiftHeld(ev)
          scheduleDraftRender()
        }
        ev.preventDefaultAction = true
      })

      // A second finger turns the gesture into a pinch-zoom, which OSD still
      // applies in shape mode. canvas-press only fires for the first finger,
      // which has usually moved a little before the second one lands, so a
      // drag is already under way and the lift at the end raises
      // canvas-drag-end: without this, a pinch would commit a stray shape from
      // the press point to wherever the last finger left the (now re-zoomed)
      // canvas. Drop the drag instead; shape mode stays armed for the drag
      // the user then makes, and the fingers still down just pan.
      v.addHandler('canvas-pinch', () => {
        if (addingShapeRef.current && dragStartRef.current) resetDrag()
      })

      v.addHandler('canvas-drag-end', (ev: any) => {
        const kind = addingShapeRef.current
        if (!kind || !dragStartRef.current || !editStateRef.current) return
        // Capture all in-flight state BEFORE exiting shape mode, since
        // setAddingShape(null) clears the freehand stroke ref and the drag
        // start ref via its centralised cleanup branch. points() is already
        // capped at MAX_FREEHAND_POINTS, so the server will accept it.
        const start = dragStartRef.current
        const points = kind === 'freehand' ? (freehandRef.current?.points() ?? []) : []
        const baseStyle = {
          stroke_color: SHAPE_DEFAULTS.stroke_color,
          fill_enabled: SHAPE_DEFAULTS.fill_enabled,
          fill_opacity: SHAPE_DEFAULTS.fill_opacity,
          // Freehand-only in effect; rect/circle carry it harmlessly.
          smoothing: SHAPE_DEFAULTS.smoothing,
        }

        // Always exit shape mode on drag-end — a tap or too-small drag is a
        // cancel, and the user can click the kind button again to retry.
        setAddingShape(null)

        // Newly-drawn shapes stack above existing shapes but below pins, so the
        // "pins above shapes" default holds even when a shape is drawn last.
        const shapeZ = nextShapeZ(editStateRef.current.pins, editStateRef.current.shapes_l0)

        if (kind === 'freehand') {
          if (points.length < 2) return
          const bb = freehandBounds(points)
          onAddShapeRef.current({
            id: makeShapeId(),
            kind: 'freehand',
            x: bb.x, y: bb.y, w: bb.w, h: bb.h,
            ...baseStyle,
            points,
            label: '',
            label_position: 'above',
            z: shapeZ,
            group_id: '',
          })
        } else if (isStraightKind(kind)) {
          const viewportPoint = v.viewport.pointFromPixel(ev.position)
          const imgPoint = v.viewport.viewportToImageCoordinates(viewportPoint)
          const snap = shiftHeld(ev) || dragSnapRef.current
          const pts = straightPoints(kind, start, imgPoint, snap, v.viewport.getRotation() || 0)
          // A tap, or a drag too short to see, is a cancel (as for a box).
          const spine = kind === 'line' ? [pts[0], pts[1]] : [pts[1], pts[2]]
          if (Math.hypot(spine[1].x - spine[0].x, spine[1].y - spine[0].y) <= 1) return
          const bb = freehandBounds(pts)
          onAddShapeRef.current({
            id: makeShapeId(),
            kind,
            x: bb.x, y: bb.y, w: bb.w, h: bb.h,
            ...baseStyle,
            points: pts,
            label: '',
            label_position: 'above',
            z: shapeZ,
            group_id: '',
          })
        } else {
          const viewportPoint = v.viewport.pointFromPixel(ev.position)
          const imgPoint = v.viewport.viewportToImageCoordinates(viewportPoint)
          const box = boxFromDrag(kind, start, imgPoint)
          if (box.w <= 1 || box.h <= 1) return
          onAddShapeRef.current({
            id: makeShapeId(),
            kind,
            x: box.x, y: box.y, w: box.w, h: box.h,
            ...baseStyle,
            points: [],
            label: '',
            label_position: 'above',
            z: shapeZ,
            group_id: '',
          })
        }
        ev.preventDefaultAction = true
      })

      // Make the Go Home button a full reset (pan + zoom + rotation).
      const detachHomeReset = attachHomeResetsRotation(v)
      // Hold the digital-zoom cap on every zoom event (pinch/wheel can
      // overshoot maxZoomPixelRatio), same as the public viewers.
      const detachZoomClamp = attachZoomClamp(v)
      const detachRotate = attachTwoFingerRotate(v)
      // No mirror-image slide from a stray ``f`` key.
      const detachNoFlip = attachNoFlipKey(v)

      // Track viewport updates (rotate + zoom + pan) so pin labels stay
      // horizontal AND shape labels/badges keep tracking their shapes'
      // current rotated AABB in screen pixels (which scales with zoom).
      // rAF-coalesce: update-viewport fires every animation frame; batching
      // into a single rAF prevents redundant DOM read/write cycles per frame.
      let rafId = 0
      const onViewportUpdate = () => {
        if (rafId) return
        rafId = requestAnimationFrame(() => {
          rafId = 0
          applyAllLabelCounterRotations()
        })
      }
      v.addHandler('update-viewport', onViewportUpdate)
      // A web font that arrives after the labels were placed changes their
      // widths, which a shape's badge goes by (it keeps left of a wide
      // label): place them again then too.
      const fonts = typeof document !== 'undefined' ? document.fonts : undefined
      fonts?.addEventListener?.('loadingdone', onViewportUpdate)

      cleanup = () => {
        // Capture the viewport BEFORE destroying so the next effect run
        // (debug toggle, etc.) can restore it. Tagged with the slide token so
        // a slide-change cleanup can't bleed into the new slide's viewport.
        try {
          savedViewportRef.current = {
            slidePublicId,
            bounds: v.viewport.getBounds(),
            rotation: v.viewport.getRotation(),
          }
        } catch {
          savedViewportRef.current = null
        }
        detachOpenFailed()
        detachPinGesture()
        detachHomeReset()
        detachZoomClamp()
        detachRotate()
        detachNoFlip()
        v.removeHandler('update-viewport', onViewportUpdate)
        fonts?.removeEventListener?.('loadingdone', onViewportUpdate)
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0 }
        // A queued draft frame would add its overlay to the destroyed viewer.
        if (draftRafRef.current) { cancelAnimationFrame(draftRafRef.current); draftRafRef.current = 0 }
        // So would a move under way: its pointer is gone with the viewer.
        cancelMoveFrame()
        moveDragRef.current = null
        v.destroy()
        // Null the ref so the next effect body and any concurrent
        // step/overlay effects don't operate on a destroyed viewer.
        if (osdRef.current === v) osdRef.current = null
      }
    })()

    return () => {
      cancelled = true
      if (cleanup) cleanup()
    }
    // Track only the slide identity, not the `tour` object reference: the
    // editor's refresh() replaces `tour` with a fresh object after every save,
    // and depending on that ref would tear down OSD and re-fetch tiles on
    // every save — visible as a black flash in the editor. (tile_version is a
    // scalar that moves only on a WSI replace, so it re-opens just then.)
  }, [tour?.slide_id, debugMode, isSzi, slide?.id, slide?.tile_version, viewerSettingsLoaded, maxZoomPixelRatio, immediateRender, maxImageCacheCount])

  // Scale bar attaches once OSD's "open" event fires (osdGen bump).
  useEffect(() => {
    if (!slide || !osdRef.current || !scaleBarDivRef.current) return
    // Per-axis MPP: correct on a rotated anisotropic slide (see lib/scalebar).
    const mpp = slidePixelSize(slide)
    if (!mpp) return
    const detach = attachScaleBar({ viewer: osdRef.current, mpp, container: scaleBarDivRef.current as HTMLDivElement })
    return () => { try { detach() } catch {} }
  }, [slide?.mpp_x, slide?.mpp_y, tour?.slide_id, osdGen])

  // The selection's outline and the pointer's glow follow the list without
  // redrawing the step. (Before the redraw below, so that one, when both
  // change at once, already outlines what is selected.)
  useEffect(() => {
    highlightKeysRef.current = highlightKeys
    applyHighlight()
    // Keyed on the joined keys: callers pass a fresh array every render.
  }, [highlightKeys.join('|')])
  useEffect(() => {
    hoverKeysRef.current = hoverKeys
    applyHover()
    // Keyed on the joined keys: callers pass a fresh array every render.
  }, [hoverKeys.join('|')])

  // Re-render committed annotations whenever the selected step or its
  // annotations change, or when OSD finishes loading (osdGen bump) so a race
  // between step selection and tile-source open doesn't leave the canvas
  // annotation-free. The in-progress draft is handled by the next effect
  // so a freehand drag doesn't churn through every committed overlay.
  // Only feed the draft editState when the step on screen IS the step being
  // edited. Peeking at another step (selectedStep != editingStep) must draw
  // that step's committed pins/shapes, not the edited step's uncommitted draft.
  const shownEdit = selectedStep?.id === editingStep?.id ? editState : null
  useEffect(() => {
    pickableRef.current = !!selectedStep && !!shownEdit
    const openGroup = shownEdit ? openGroupId : null
    const deps = [selectedStep, editingStep, osdGen, !!shownEdit, shownEdit?.pins, shownEdit?.shapes_l0]
    // Nothing but the open group changed: show it on the step as drawn.
    const drawn = drawnRef.current
    if (drawn && deps.every((d, i) => d === drawn.deps[i]) && showOpenGroup(openGroup)) return
    // Annotations moved and nothing else: place them where they now are (the
    // drag left them there). Drawing the step again took seconds at a
    // thousand pins and a thousand shapes (see showOpenGroup).
    if (drawn && shownEdit && deps.slice(0, 4).every((d, i) => d === drawn.deps[i])) {
      const moved = movedOnly({ pins: drawn.pins, shapes_l0: drawn.shapes }, shownEdit)
      if (moved) {
        showMovedBy(moved, 0, 0)
        drawn.pins = shownEdit.pins
        drawn.shapes = shownEdit.shapes_l0
        drawn.deps = deps
        if (showOpenGroup(openGroup)) return
      }
    }
    renderStepAnnotations(selectedStep, shownEdit, openGroup)
    if (drawnRef.current) drawnRef.current.deps = deps
    // Keyed on the annotations alone (all the canvas draws of the edit), so
    // typing a step's label or description doesn't redraw the step.
  }, [selectedStep, editingStep, osdGen, !!shownEdit, shownEdit?.pins, shownEdit?.shapes_l0, openGroupId])

  // The move mode ends with what it moves (deleted, ungrouped, reloaded) and
  // when another step is shown; Escape leaves it too.
  useEffect(() => {
    if (moving && (!shownEdit || expandKeys(shownEdit.pins, shownEdit.shapes_l0, moving).length === 0)) setMoving(null)
  }, [moving, shownEdit])
  useEffect(() => {
    if (!moving) return
    // Seen on the way down: a dialog may be gone by the time the key is here
    // again, closed by it.
    let dialogOpen = false
    const onKeyCapture = () => { dialogOpen = document.querySelector('[role="dialog"]') !== null }
    const onKey = (e: KeyboardEvent) => {
      // Not the Escape that closes a dialog, nor of a field that used it, nor
      // of an input method's.
      if (e.key === 'Escape' && !dialogOpen && !e.defaultPrevented && !e.isComposing) setMoving(null)
    }
    window.addEventListener('keydown', onKeyCapture, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [moving])

  // Manage the single draft overlay independently of the committed render
  // path. Runs on every draftShape mutation (at most once per animation
  // frame during a drag; see scheduleDraftRender) but only touches OSD's
  // overlay list for the draft itself.
  useEffect(() => {
    const viewer = osdRef.current
    if (!viewer) return
    if (draftOverlayElRef.current) {
      try { viewer.removeOverlay(draftOverlayElRef.current) } catch {}
      draftOverlayElRef.current = null
    }
    if (!draftShape) return
    const draftOverlay = createShapeOverlay(draftShape)
    // Tint outline so the in-progress draft is visually distinct from
    // committed shapes (which only carry the standard border).
    draftOverlay.root.style.outline = `1px solid ${resolveShapeColor(draftShape.stroke_color)}`
    // The draft always paints above committed overlays: this effect runs after
    // the committed-render effect, so its overlay is appended last, and OSD
    // stacks overlays by insertion order.
    const vp = viewer.viewport.imageToViewportRectangle(
      new OpenSeadragon.Rect(draftShape.x, draftShape.y, draftShape.w, draftShape.h),
    )
    viewer.addOverlay({ element: draftOverlay.root, location: vp })
    draftOverlayElRef.current = draftOverlay.root
  }, [draftShape, osdGen])

  // While editing a step, sync the canvas viewport to the edited center/FOV.
  // The editor's FOV fields hold physical µm; convert them to the stored
  // units stepViewportBounds frames with (identity for square pixels; see
  // lib/tourStepView).
  //
  // The effect also re-runs whenever `editingStep` or `slide` is merely a new
  // object with the same values ("Save as preset", any refresh(), ↑/↓ or
  // delete renumbering the steps), so what it frames is remembered in
  // lastAppliedViewRef (the five field strings plus the slide's scale, see
  // viewScaleKey) and only a CHANGED view is framed again. Without that,
  // each such re-render would snap a viewport the user had panned away back onto
  // the edited step. openEditor clears the memo, so opening a step always
  // frames it; "apply current view" records what it captured, which is
  // already on screen.
  useEffect(() => {
    if (!editingStep || !editState || !slide || !osdRef.current) return
    const rotStr = editState.rotation_deg.trim()
    const wStr = editState.fov_um_w.trim()
    const hStr = editState.fov_um_h.trim()
    const cxStr = editState.center_x.trim()
    const cyStr = editState.center_y.trim()
    const rot = Number(rotStr)
    const fovUmW = Number(wStr)
    const fovUmH = Number(hStr)
    const cx = Number(cxStr)
    const cy = Number(cyStr)
    if (
      !rotStr || !wStr || !hStr || !cxStr || !cyStr
      || !Number.isFinite(rot) || !Number.isFinite(fovUmW) || !Number.isFinite(fovUmH)
      || !Number.isFinite(cx) || !Number.isFinite(cy)
      || fovUmW <= 0 || fovUmH <= 0
    ) {
      // Nothing to frame while a field is blank or invalid — and forget what
      // was framed, so retyping the very value that was there (clear, then
      // type it back) frames it again instead of matching the stale memo.
      lastAppliedViewRef.current = null
      return
    }
    const scale = viewScaleKey(slide)
    const last = lastAppliedViewRef.current
    if (
      last && last.rotation_deg === rotStr && last.fov_um_w === wStr && last.fov_um_h === hStr
      && last.center_x === cxStr && last.center_y === cyStr && last.scale === scale
    ) {
      return
    }
    const viewer = osdRef.current
    const fov = fovFromPhysical(slide, rot, { w: fovUmW, h: fovUmH })
    const vpRect = stepViewportBounds(viewer.viewport, {
      center_x: cx, center_y: cy, fov_um_w: fov.w, fov_um_h: fov.h, rotation_deg: rot,
    }, stepMpp(slide))
    viewer.viewport.setRotation(rot)
    viewer.viewport.fitBounds(vpRect, true)
    lastAppliedViewRef.current = { rotation_deg: rotStr, fov_um_w: wStr, fov_um_h: hStr, center_x: cxStr, center_y: cyStr, scale }
  }, [editingStep, editState?.rotation_deg, editState?.fov_um_w, editState?.fov_um_h, editState?.center_x, editState?.center_y, slide])

  function jumpToStep(s: Step) {
    if (!slide || !osdRef.current) return
    const viewer = osdRef.current
    const vpRect = stepViewportBounds(viewer.viewport, s, stepMpp(slide))
    viewer.viewport.setRotation(s.rotation_deg || 0)
    viewer.viewport.fitBounds(vpRect, true)
  }

  function captureCurrentView() {
    if (!osdRef.current || !slide) return null
    // Exact inverse of stepViewportBounds (see lib/tourStepView), so applying
    // the captured values reproduces this framing at any rotation, and slides
    // without an MPP record the real field instead of a fixed placeholder.
    // The FOV is in stored units: what a new step persists as-is, and what
    // the editor converts with fovToPhysical before showing it.
    return captureStepFrame(osdRef.current.viewport, stepMpp(slide))
  }

  function resetLastAppliedView() {
    lastAppliedViewRef.current = null
  }

  function rememberAppliedView(view: { rotation_deg: string; fov_um_w: string; fov_um_h: string; center_x: string; center_y: string }) {
    lastAppliedViewRef.current = { ...view, scale: slide ? viewScaleKey(slide) : '' }
  }

  function cancelDraft() {
    resetDrag()
  }

  return {
    viewerDivRef,
    scaleBarDivRef,
    addingPin,
    setAddingPin,
    addingShape,
    setAddingShape,
    moving,
    setMoving,
    isDragging,
    pendingPin,
    setPendingPin,
    draftShape,
    cancelDraft,
    mouseCoords,
    loadError,
    jumpToStep,
    captureCurrentView,
    resetLastAppliedView,
    rememberAppliedView,
  }
}
