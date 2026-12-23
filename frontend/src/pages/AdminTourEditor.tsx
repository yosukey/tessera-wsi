import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate, useParams } from 'react-router'
import SafeMarkdown from '../components/SafeMarkdown'
import ImageAdjustControls from '../components/ImageAdjustControls'
import ConflictBanner from '../components/admin/ConflictBanner'
import DebugToggle from '../components/DebugToggle'
import MouseCoordsOverlay from '../components/MouseCoordsOverlay'
import TourAssetsPanel from '../components/admin/TourAssetsPanel'
import TourPublicUrl from '../components/admin/TourPublicUrl'
import TourStepEditForm from '../components/admin/TourStepEditForm'
import TourEditSaveBar from '../components/admin/TourEditSaveBar'
import TourMetadataModal from '../components/admin/TourMetadataModal'
import { ColorDraftContext } from '../components/admin/colorDraft'
import { LinkButton, VisibilitySelect, LockFieldset } from '../components/ui'
import { Visibility, VisibilityError, applyVisibility, visibilityOf } from '../lib/visibility'
import { apiErrorMessage } from '../lib/admin/apiError'
import { useTourViewer } from '../hooks/useTourViewer'
import { useDebugParam } from '../hooks/useDebugParam'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { useUnsavedNavigationGuard } from '../hooks/useUnsavedNavigationGuard'
import { useViewportHeight } from '../hooks/useViewportHeight'
import { useInFlight } from '../hooks/useInFlight'
import { TOUR_EDITOR_STACK_QUERY, tourEditorLayout } from '../lib/tourEditorLayout'
import { useI18n } from '../lib/i18n'
import {
  DEFAULT_IMAGE_ADJUST,
  ImageAdjust,
  cssFilterString,
  imageAdjustFromSlide,
} from '../lib/imageAdjust'
import {
  PinItem,
  PinShape,
  Shape,
  Slide,
  TourDetail,
  TourSummary,
  adminAddStep,
  adminAppendStepAnnotations,
  adminDeleteStep,
  adminDeleteTour,
  adminGetSlide,
  adminGetTour,
  adminListTourAssets,
  adminPreviewLinkProps,
  adminReorderSteps,
  adminSaveSlideImageAdjust,
  adminUpdateStep,
  adminUpdateTour,
  isAbortError,
  isApiCodeError,
  isManagerOrAboveFromToken,
  isUnauthorizedError,
  normalizeTransitionMode,
  stepConflictOf,
  tourConflictOf,
  tourVisibilityApi,
  DEFAULT_TRANSITION_MODE,
} from '../lib/api'
import { DEFAULT_PIN_SHAPE, normalizePinShape, normalizeRotationDeg } from '../lib/tourPins'
import { MAX_FREEHAND_POINTS, findOverCapShape, normalizeShape } from '../lib/tourShapes'
import { LAYER_PIN_BASE, nextPinZ } from '../lib/tourLayers'
import { annotationKey, annotationNumbers, annotationRows, expandKeys, openGroupId } from '../lib/tourAnnotationList'
import { addToGroup, normalizeGroups } from '../lib/tourGroups'
import { moveAnnotations } from '../lib/tourMove'
import { TimedOutError, withTimeout } from '../lib/withTimeout'
import { slidePixelSize } from '../lib/scalebar'
import { FALLBACK_MPP, fovFromPhysical, fovToPhysical } from '../lib/tourStepView'
import {
  type EditState,
  type Step,
  type StepSaveResult,
  applyStepOrder,
  discardConfirmKey,
  makePinId,
  makeShapeId,
  mergeStep,
  resolveStepSave,
  stepPins,
} from '../lib/tourEditHelpers'

// Ctrl+S, or ⌘+S on a Mac.
function isSaveShortcut(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's'
}

// The longest a step save, with the reload after it, may take: the editor is
// locked meanwhile, and a connection gone silent must not keep it so.
const STEP_SAVE_TIMEOUT_MS = 60_000

export default function AdminTourEditor() {
  const { t } = useI18n()
  const { tourId } = useParams()
  const tid = Number(tourId)
  const nav = useNavigate()

  const [debugMode, toggleDebug] = useDebugParam()

  const [tour, setTour] = useState<TourSummary | null>(null)
  const [slide, setSlide] = useState<Slide | null>(null)
  const [steps, setSteps] = useState<Step[]>([])
  const [msg, setMsg] = useState('')
  // The tour could not be loaded (the reason is in `msg`); offers a retry.
  const [loadFailed, setLoadFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [assets, setAssets] = useState<{ name: string; url: string }[]>([])
  // The server's per-file tour-asset cap, from the asset listing.
  const [assetMaxBytes, setAssetMaxBytes] = useState<number | null>(null)
  const [editingTitle, setEditingTitle] = useState<string | null>(null)
  // A title save is in flight. The input is read-only meanwhile: the save
  // closes the editor on success, and anything typed after the request went
  // out would be dropped with it. The ref guards a second Enter that lands
  // before the state does.
  const [titleSaving, setTitleSaving] = useState(false)
  const titleSavingRef = useRef(false)
  const [editingStepId, setEditingStepId] = useState<number | null>(null)
  const [editState, setEditState] = useState<EditState | null>(null)
  const [selectedStepId, setSelectedStepId] = useState<number | null>(null)
  const [pendingPinShape, setPendingPinShape] = useState<PinShape | null>(null)
  // The open step's annotation list (lib/tourAnnotationList keys): the rows
  // ticked for a bulk action (also outlined on the canvas) and the one row
  // whose details are open. Both reset whenever the editor opens or closes.
  const [selectedAnnotationKeys, setSelectedAnnotationKeys] = useState<string[]>([])
  const [openAnnotationKey, setOpenAnnotationKey] = useState<string | null>(null)
  // Counts canvas picks, so picking the open row again still shows it.
  const [annotationReveal, setAnnotationReveal] = useState(0)
  // The list row under the pointer, which glows on the canvas.
  const [hoverAnnotationKey, setHoverAnnotationKey] = useState<string | null>(null)
  // The group a newly placed annotation joins ("Draw into this group"), or
  // null. Mirrored in a ref for the viewer's placement callbacks.
  const [drawIntoGroupId, setDrawIntoGroupId] = useState<string | null>(null)
  const drawIntoGroupRef = useRef<string | null>(null)
  useLayoutEffect(() => { drawIntoGroupRef.current = drawIntoGroupId }, [drawIntoGroupId])
  // The open step's label field (Save brings a blank one into view) and its
  // card (the save bar's "Editing …" scrolls back to it).
  const stepLabelInputRef = useRef<HTMLInputElement>(null)
  const editingCardRef = useRef<HTMLDivElement>(null)
  // Whether the top-left nav overlay (dashboard link, title, visibility,
  // preview, delete, public URL) is expanded. Default expanded so the controls
  // are discoverable; collapsing shrinks it to a small chip so the operator can
  // see the top-left of the WSI unobstructed. Manual toggle only — it does NOT
  // auto-collapse on canvas clicks (the operator clicks the slide constantly).
  const [navOpen, setNavOpen] = useState(true)
  // Image adjustment (brightness/contrast/saturation) for the editor preview.
  // Seeded from the slide's saved preset so the editor shows the same look the
  // public viewer will; managers can retune and persist it back as the preset.
  const [imageAdjust, setImageAdjust] = useState<ImageAdjust>(DEFAULT_IMAGE_ADJUST)
  // Guards the create-step operations (add / duplicate) against double-submit.
  // Both compute their order from the current `steps` snapshot, so a second
  // click while the first request is still in flight would derive the same
  // order and land two steps at the same position (or trip a 409 on reorder).
  const [stepBusy, setStepBusy] = useState(false)
  // Guards the two-request applyVisibility sequence so rapid clicks can't
  // interleave runs computed from stale tour flags (which would persist a
  // visibility state contradicting the admin's last click).
  const [visBusy, setVisBusy] = useState(false)
  // Deleting the tour: everything else waits for it (it leaves the page).
  const deleteTourRequest = useInFlight()
  // Every write that sends the tour revision (a step add / duplicate / move /
  // delete, the visibility, the title, the tour's metadata) waits for the
  // others: two out at once would refuse the second as "changed elsewhere".
  const tourWriteBusy = stepBusy || visBusy || titleSaving || deleteTourRequest.busy
  // Snapshot of the editor state that matches what is saved: taken on
  // startEdit, and replaced by the submitted state when a save lands but the
  // step stays open (see saveEdit). Used to detect unsaved changes
  // and confirm before discarding them. JSON-stringified once (instead of a
  // structural compare every render) and fed into the `stepDirty` memo below,
  // which drives confirmDiscardStepIfDirty (Cancel, switching to edit another
  // step) and, through isDirty, confirmDiscardIfDirty (the dashboard link),
  // Back / Forward and the beforeunload guard.
  const [editBaseline, setEditBaseline] = useState<string | null>(null)
  // Id of the step whose save request is in flight, or null. Until its answer
  // has been applied nothing of the steps can be edited: not the open one (its
  // form, its Save and Cancel, its annotations on the slide), which the answer
  // closes, nor the list. Looking around (pan, zoom, another step) goes on.
  const [savingStepId, setSavingStepId] = useState<number | null>(null)
  const stepSaving = savingStepId !== null
  // The writes to the step list wait for that and for each other.
  const stepListLocked = tourWriteBusy || stepSaving
  // Live mirrors for the continuations of requests, which otherwise only see
  // the state captured when they started. Layout effects so they are current
  // before any network callback can run after a commit.
  const editStateRef = useRef<EditState | null>(null)
  const editingStepIdRef = useRef<number | null>(null)
  useLayoutEffect(() => { editStateRef.current = editState }, [editState])
  useLayoutEffect(() => { editingStepIdRef.current = editingStepId }, [editingStepId])
  // The step revision the open editor was loaded from (startEdit) or last
  // saved at (saveEdit), sent with every save as expected_revision: the
  // server refuses (409) a save built on a version of the step this editor
  // never saw — one saved from another window, by another admin, or an
  // append from "Copy to next step" — instead of silently replacing it.
  // null = unknown (sends none: unconditional).
  const [editRevision, setEditRevision] = useState<number | null>(null)
  // The server's current copy of the open step after a save was refused for
  // that reason. While set, the editor keeps the user's edits and offers
  // "Reload (discard my changes)" / "Overwrite with mine".
  const [stepConflict, setStepConflict] = useState<Step | null>(null)
  // The tour's current title after a title save was refused because the tour
  // changed elsewhere (shown beside the still-open title input).
  const [titleConflict, setTitleConflict] = useState<string | null>(null)
  // Whether the tour metadata dialog is open (it guards its own unsaved
  // changes: closing it asks first).
  const [metadataOpen, setMetadataOpen] = useState(false)
  // Whether that dialog holds unsaved picks (it reports them; see isDirty).
  const [metadataDirty, setMetadataDirty] = useState(false)

  const sortedSteps = useMemo(() => [...steps].sort((a, b) => (a.order - b.order) || (a.id - b.id)), [steps])
  const selected = useMemo(() => sortedSteps.find((s) => s.id === selectedStepId) || null, [sortedSteps, selectedStepId])
  const editingStep = useMemo(() => sortedSteps.find((s) => s.id === editingStepId) || null, [sortedSteps, editingStepId])

  // The colour boxes of the open editor holding a code not yet applied, by
  // box (each reports its own: see ColorDraftContext).
  const [colorDrafts, setColorDrafts] = useState<ReadonlySet<string>>(() => new Set())
  const reportColorDraft = useCallback((box: string, pending: boolean) => {
    setColorDrafts((prev) => {
      if (prev.has(box) === pending) return prev
      const next = new Set(prev)
      if (pending) next.add(box)
      else next.delete(box)
      return next
    })
  }, [])

  // Unsaved-changes guard, per source: an open step editor that diverges from
  // its saved baseline (or holds a colour code not yet applied), the inline
  // title editor diverging from the saved title, and the metadata dialog
  // holding unsaved picks. Kept apart so each prompt names what would
  // actually be lost.
  const stepDirty = useMemo(
    () => !!editState && editBaseline !== null && (JSON.stringify(editState) !== editBaseline || colorDrafts.size > 0),
    [editState, editBaseline, colorDrafts],
  )
  const titleDirty = editingTitle !== null && editingTitle !== (tour?.title ?? '')
  const isDirty = stepDirty || titleDirty || metadataDirty
  const discardMessage = t(discardConfirmKey(stepDirty, titleDirty, metadataDirty))

  // Mirror into a ref so the (mount-once) beforeunload listener always sees
  // the live value without re-subscribing on every keystroke.
  const isDirtyRef = useRef(false)
  useEffect(() => { isDirtyRef.current = isDirty }, [isDirty])

  // Warn on tab close / refresh / navigation away from the SPA while there are
  // unsaved edits. Modern browsers show their own generic prompt and ignore
  // any custom string, so opting in via preventDefault is all that is needed.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (!isDirtyRef.current) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])
  // Browser Back / Forward (BrowserRouter has no useBlocker) asks first too.
  // In-app exits go through leaveEditor so they don't stack on its history
  // sentinel.
  const leaveEditor = useUnsavedNavigationGuard(isDirty, discardMessage)
  // Slide above sidebar on a narrow screen instead of a 560px sidebar that
  // leaves the slide no room.
  const stacked = useMediaQuery(TOUR_EDITOR_STACK_QUERY)
  const appHeight = useViewportHeight()
  const layout = tourEditorLayout(stacked, appHeight)

  // Confirm for leaving the editor (the dashboard link), which discards every
  // unsaved edit. Returns true when it's safe to proceed.
  function confirmDiscardIfDirty(): boolean {
    return !isDirty || confirm(discardMessage)
  }
  // Confirm for actions that discard only the open step editor's edits
  // (Cancel, switching to edit another step): an unsaved title is kept by
  // them, so it is no reason to ask.
  function confirmDiscardStepIfDirty(): boolean {
    return !stepDirty || confirm(t('adminTour.discardChangesConfirm'))
  }

  // The canvas outlines every annotation the ticked rows stand for (a group's
  // row, all its members), and numbers the members of the open group.
  const annotationListRows = useMemo(
    () => (editState ? annotationRows(editState.pins, editState.shapes_l0) : []),
    [editState],
  )
  const highlightedAnnotationKeys = useMemo(
    () => (editState ? expandKeys(editState.pins, editState.shapes_l0, selectedAnnotationKeys) : []),
    [editState, selectedAnnotationKeys],
  )
  const openAnnotationGroup = openGroupId(annotationListRows, openAnnotationKey)
  const hoveredAnnotationKeys = useMemo(
    () => (editState && hoverAnnotationKey ? expandKeys(editState.pins, editState.shapes_l0, [hoverAnnotationKey]) : []),
    [editState, hoverAnnotationKey],
  )
  // An annotation clicked on the canvas. Shift / Ctrl / ⌘ adds its row to
  // (or takes it from) the selection. A plain click opens its row; a member
  // of a group opens the group first, then, clicked again, its own row.
  function pickAnnotation(key: string, additive: boolean) {
    const state = editStateRef.current
    if (!state) return
    const row = annotationRows(state.pins, state.shapes_l0)
      .find((r) => r.key === key || (r.kind === 'group' && r.members.some((m) => m.key === key)))
    if (!row) return
    if (additive) {
      setSelectedAnnotationKeys((prev) => (prev.includes(row.key) ? prev.filter((k) => k !== row.key) : [...prev, row.key]))
      return
    }
    setOpenAnnotationKey((prev) => {
      if (row.kind !== 'group') return key
      const groupOpen = prev === row.key || row.members.some((m) => m.key === prev)
      return groupOpen ? key : row.key
    })
    setAnnotationReveal((n) => n + 1)
  }
  // "Draw into this group" ends with the group (ungrouped, deleted, reloaded).
  useEffect(() => {
    if (drawIntoGroupId && !annotationListRows.some((r) => r.kind === 'group' && r.groupId === drawIntoGroupId)) {
      setDrawIntoGroupId(null)
    }
  }, [drawIntoGroupId, annotationListRows])

  const viewer = useTourViewer({
    tour,
    slide,
    debugMode,
    selectedStep: selected,
    editState,
    editingStep,
    highlightKeys: highlightedAnnotationKeys,
    openGroupId: openAnnotationGroup,
    hoverKeys: hoveredAnnotationKeys,
    onPickAnnotation: stepSaving ? undefined : pickAnnotation,
    onAddPin: (x, y) => {
      const id = makePinId()
      const group = drawIntoGroupRef.current ?? ''
      setEditState((prev) => prev ? {
        ...prev,
        // New pins land on top of every existing annotation; drawn into a
        // group, on top of the group's members instead.
        ...addToGroup(prev.pins, prev.shapes_l0, {
          kind: 'pin',
          item: {
            id,
            x, y,
            shape: pendingPinShape ?? DEFAULT_PIN_SHAPE, color: 'red', rotation_deg: 0, label: '',
            z: nextPinZ(prev.pins, prev.shapes_l0),
            group_id: '',
          },
        }, group),
      } : prev)
      setPendingPinShape(null)
      // Open the new pin's details, ready for its label.
      setOpenAnnotationKey(annotationKey('pin', id))
    },
    onAddShape: (shape) => {
      const group = drawIntoGroupRef.current ?? ''
      setEditState((prev) => prev ? ({
        ...prev,
        ...addToGroup(prev.pins, prev.shapes_l0, { kind: 'shape', item: normalizeShape(shape) }, group),
      }) : prev)
      setOpenAnnotationKey(annotationKey('shape', shape.id))
    },
    onMoveAnnotations: (keys, dx, dy) => {
      setEditState((prev) => prev ? {
        ...prev,
        ...moveAnnotations(prev.pins, prev.shapes_l0, new Set(keys), dx, dy),
      } : prev)
    },
  })
  // A Move button of the open step's list. The slide may be showing another
  // step (picked to look at): what is to be moved has to be on it.
  function setMovingAnnotations(keys: readonly string[] | null) {
    if (keys && editingStepId !== null) setSelectedStepId(editingStepId)
    viewer.setMoving(keys)
  }

  async function refresh(signal?: AbortSignal) {
    const d = await adminGetTour(tid, { signal })
    setTour(d.tour)
    setSteps(d.steps || [])
    // The admin slide endpoint serves the parent even while it is a draft
    // (e.g. cascade-unpublished by the slide toggle), so such a tour stays
    // editable.
    const s = await adminGetSlide(d.tour.slide_id, { signal })
    setSlide(s)
    const a = await adminListTourAssets(tid, { signal })
    setAssets(a.items || [])
    setAssetMaxBytes(a.max_bytes ?? null)
    setLoadFailed(false)
  }

  // Adopt the tour revision a write just produced, so this editor's next tour
  // write expects it whether or not a reload follows (or succeeds). Only for
  // a write this editor has already applied to its own state: a step add is
  // not one (its new step arrives with the reload; see addStepFromCurrentView).
  function adoptTourRevision(revision: number) {
    setTour((prev) => (prev ? { ...prev, revision } : prev))
  }

  // Reload after a write that already succeeded. A failure is returned as a
  // message for "saved, but reloading failed" — never reported as the write
  // failing (which would invite a needless retry) nor left as an unhandled
  // rejection.
  async function reloadAfterWrite(signal?: AbortSignal): Promise<string | null> {
    try {
      await refresh(signal)
      return null
    } catch (err) {
      return apiErrorMessage(err, t) || t('adminTour.loadFailed')
    }
  }

  // Adopt a tour envelope the server sent with a 409 — its current tour and
  // steps, revisions included — without refresh()'s extra round trips (a
  // tour write never changes the slide or the assets).
  function applyTourDetail(d: TourDetail) {
    setTour(d.tour)
    setSteps(d.steps || [])
  }

  // Shared catch for the tour-structure operations (add / duplicate / move /
  // delete): when the tour changed elsewhere since this editor loaded it, the
  // action computed from the stale copy was refused as a whole, so adopt the
  // server's copy and ask for a retry. Returns false for any other error.
  function handleTourConflict(err: unknown): boolean {
    const current = tourConflictOf(err)
    if (!current) return false
    applyTourDetail(current)
    setMsg(t('adminTour.apiErr.tourConflict'))
    return true
  }

  useEffect(() => {
    // A non-numeric :tourId (typo, hand-edited URL) makes Number() return NaN.
    // Without this guard the editor would fire adminGetTour(NaN) — a guaranteed 422/404 —
    // and strand the admin on an empty editor with an error banner. Bounce
    // back to the dashboard instead.
    if (!Number.isFinite(tid)) {
      nav('/admin/dashboard', { replace: true })
      return
    }
    const ctrl = new AbortController()
    setLoadFailed(false)
    refresh(ctrl.signal).catch((err) => {
      if (isAbortError(err)) return
      // Only bounce back to login on auth failure (missing / revoked staff
      // token). Other failures (network blip, missing tour, 404 on a deleted
      // slide) shouldn't dump the admin onto the login page; surface them in
      // the status banner instead so the admin can react. The login screen
      // replaces this entry, as in AdminDashboard.
      if (isUnauthorizedError(err)) {
        nav('/admin', { replace: true })
        return
      }
      setMsg(apiErrorMessage(err, t) || t('adminTour.loadFailed'))
      setLoadFailed(true)
    })
    return () => ctrl.abort()
  }, [tid, reloadKey])

  // Seed the image adjustment from the slide's saved preset once the slide
  // loads. Keyed on slide identity (not the object ref) so the post-save
  // refresh()—which replaces `slide` with a fresh object every save—doesn't
  // discard the manager's in-session tweaks.
  useEffect(() => {
    if (slide) setImageAdjust(imageAdjustFromSlide(slide))
  }, [slide?.id])

  // Leave every canvas editing mode, so that the viewer is not left armed as the
  // step is saved, closed or opened (which would bleed into the next one edited).
  function disarmCanvas() {
    viewer.setAddingPin(false)
    viewer.setAddingShape(null)
    viewer.setMoving(null)
    viewer.cancelDraft()
    setPendingPinShape(null)
  }

  // Tear down the step editor in one place, for save / cancel / delete.
  function resetEditorState() {
    setEditingStepId(null)
    setEditState(null)
    setEditBaseline(null)
    setDrawIntoGroupId(null)
    setEditRevision(null)
    setStepConflict(null)
    disarmCanvas()
    viewer.setPendingPin(null)
    setSelectedAnnotationKeys([])
    setOpenAnnotationKey(null)
    setHoverAnnotationKey(null)
  }
  // The open step deleted elsewhere (a reload no longer lists it): close the
  // editor, which has nothing left to save to, rather than leave it half-open.
  // Said on a line of its own, which the message of whatever caused the
  // reload doesn't replace; it goes when a step is opened again.
  const [editingStepGone, setEditingStepGone] = useState(false)
  useEffect(() => {
    if (editingStepId === null || editingStep) return
    resetEditorState()
    setEditingStepGone(true)
  }, [editingStepId, editingStep])

  // Stored (reference-unit) FOV -> the physical-µm strings the editor's FOV
  // fields hold (see lib/tourStepView). Square-pixel slides convert by
  // exactly 1, so their stored value is shown verbatim; an
  // anisotropic conversion is rounded to 0.01 µm like a captured view so the
  // inputs don't fill with float noise.
  function fovEditFields(rotationDeg: number, w: number, h: number): { fov_um_w: string; fov_um_h: string } {
    const p = fovToPhysical(slide ?? {}, rotationDeg, { w, h })
    const fmt = (physical: number, stored: number) => String(physical === stored ? stored : Number(physical.toFixed(2)))
    return { fov_um_w: fmt(p.w, w), fov_um_h: fmt(p.h, h) }
  }

  function applyCurrentViewToEdit() {
    if (!editState || !slide) return
    const view = viewer.captureCurrentView()
    if (!view) return
    // Rotation is rounded first and the FOV converted at that rounded value,
    // the one saveEdit will convert back with.
    const rot = Number(view.rot.toFixed(2))
    const fov = fovToPhysical(slide, rot, { w: view.fovUmW, h: view.fovUmH })
    const next = {
      rotation_deg: String(rot),
      fov_um_w: String(Number(fov.w.toFixed(2))),
      fov_um_h: String(Number(fov.h.toFixed(2))),
      center_x: String(Number(view.centerX.toFixed(2))),
      center_y: String(Number(view.centerY.toFixed(2))),
    }
    viewer.rememberAppliedView(next)
    setEditState({ ...editState, ...next })
  }

  async function addStepAtPosition(
    basePayload: any,
    afterStepId: number | null,
  ): Promise<{ id: number; revision: number; reorderError: string | null }> {
    // No "promote the former tail" repair here: saveEdit doesn't clamp the
    // tail's transition_mode to 'none', so a step that gains a successor keeps
    // whatever mode the author actually set (or the 'smooth' default for a
    // brand-new step) and animates into the new step without any fix-up.
    // Both requests expect a tour revision: the add the one this editor
    // loaded (a refused add throws the tour conflict to the caller), the
    // reorder the one the add itself produced — this tab's own add must not
    // count as a change made elsewhere.
    const created = await adminAddStep(tid, basePayload, tour?.revision)
    let revision = created.revision
    let reorderError: string | null = null
    if (afterStepId) {
      const ids = sortedSteps.map((st) => st.id)
      const insertAfterIdx = ids.findIndex((id) => id === afterStepId)
      // Skip the reorder when the new step is already at the tail: the server
      // appends with order = max+1, so no extra round-trip is needed.
      if (insertAfterIdx >= 0 && insertAfterIdx + 1 < ids.length) {
        ids.splice(insertAfterIdx + 1, 0, created.id)
        try {
          revision = (await adminReorderSteps(tid, ids, created.revision)).revision
        } catch (err) {
          // The step was created successfully; only the position-adjust
          // failed (e.g. the tour changed elsewhere in between). Surface this
          // to the caller so the UI can warn instead of claiming the whole
          // add failed (and leaving the user wondering where the step
          // actually landed); the caller's reload shows where it is.
          reorderError = apiErrorMessage(err, t) || 'reorder failed'
        }
      }
    }
    return { id: created.id, revision, reorderError }
  }

  // Append-order calculation. Use reduce instead of Math.max(...spread) so
  // a (very) large `steps` array can't trip a stack-size RangeError.
  function nextAppendOrder(): number {
    return steps.reduce((m, s) => Math.max(m, s.order), 0) + 1
  }

  async function addStepFromCurrentView() {
    if (!tour || !slide || stepListLocked) return
    setMsg('')
    const view = viewer.captureCurrentView()
    if (!view) return
    setStepBusy(true)

    const label = ''
    const description = ''
    const order = nextAppendOrder()

    // What the request is built from: a pin placed or a step picked while
    // it is out is not undone by its answer.
    const sentPin = viewer.pendingPin
    const selectedAtClick = selectedStepId
    const initialPins: PinItem[] = viewer.pendingPin ? [{
      id: makePinId(),
      x: viewer.pendingPin.x, y: viewer.pendingPin.y,
      shape: DEFAULT_PIN_SHAPE, color: 'red', rotation_deg: 0, label: '',
      z: LAYER_PIN_BASE,
      group_id: '',
    }] : []
    const payload: any = {
      order,
      label,
      center_x: view.centerX,
      center_y: view.centerY,
      fov_um_w: view.fovUmW,
      fov_um_h: view.fovUmH,
      rotation_deg: view.rot,
      pins: JSON.stringify(initialPins),
      description_md: description,
      transition_mode: DEFAULT_TRANSITION_MODE,
    }

    try {
      const result = await addStepAtPosition(payload, selectedStepId)
      viewer.setPendingPin((p) => (p === sentPin ? null : p))
      // The new step reaches `steps` only through the reload, so the tour
      // revision the add produced is taken from that reload too, never
      // adopted on its own: after a failed reload the editor keeps expecting
      // the revision of the list it still shows, and its next add / move /
      // delete is refused as a tour conflict (which resyncs it) instead of
      // being computed from a list without the new step.
      const reloadError = await reloadAfterWrite()
      setSelectedStepId((cur) => (cur === selectedAtClick ? result.id : cur))
      if (result.reorderError) {
        setMsg(t('adminTour.stepInsertedReorderFailed', { error: result.reorderError }))
      } else if (reloadError) {
        setMsg(t('adminTour.reloadAfterSaveFailed', { error: reloadError }))
      } else {
        setMsg(selectedStepId ? t('adminTour.stepInserted') : t('adminTour.stepAdded'))
      }
    } catch (err) {
      if (!handleTourConflict(err)) setMsg(apiErrorMessage(err, t) || t('adminTour.stepAddFailed'))
    } finally {
      setStepBusy(false)
    }
  }

  async function duplicateStep(step: Step) {
    if (stepListLocked) return
    setMsg('')
    setStepBusy(true)
    const selectedAtClick = selectedStepId
    const order = nextAppendOrder()
    const clonedPins: PinItem[] = stepPins(step).map((p) => ({
      id: makePinId(),
      x: p.x, y: p.y,
      shape: normalizePinShape(p.shape),
      color: p.color || 'red',
      rotation_deg: normalizeRotationDeg(p.rotation_deg),
      label: p.label || '',
      z: p.z,
      // Group ids are per step: the copy keeps its groups as they are.
      group_id: p.group_id || '',
    }))
    const clonedShapes: Shape[] = (step.shapes_l0 || []).map((s) => ({
      ...normalizeShape(s),
      id: makeShapeId(),
    }))
    const dupLabel = step.label ? `${step.label} (copy)` : ''
    const payload: any = {
      order,
      label: dupLabel,
      center_x: step.center_x,
      center_y: step.center_y,
      fov_um_w: step.fov_um_w,
      fov_um_h: step.fov_um_h,
      rotation_deg: step.rotation_deg,
      pins: JSON.stringify(clonedPins),
      // admin_add_step accepts shapes_l0 directly, so no create-then-update
      // round-trip is needed (which would leave a half-cloned step on disk
      // if the follow-up PATCH failed).
      shapes_l0: JSON.stringify(clonedShapes),
      description_md: step.description_md || '',
      transition_mode: normalizeTransitionMode(step.transition_mode),
    }

    try {
      const result = await addStepAtPosition(payload, step.id)
      // The revision comes with the reload, as in addStepFromCurrentView.
      const reloadError = await reloadAfterWrite()
      setSelectedStepId((cur) => (cur === selectedAtClick ? result.id : cur))
      if (result.reorderError) {
        setMsg(t('adminTour.stepDuplicatedReorderFailed', { error: result.reorderError }))
      } else if (reloadError) {
        setMsg(t('adminTour.reloadAfterSaveFailed', { error: reloadError }))
      } else {
        setMsg(t('adminTour.stepDuplicated'))
      }
    } catch (err) {
      if (!handleTourConflict(err)) setMsg(apiErrorMessage(err, t) || t('adminTour.stepDuplicateFailed'))
    } finally {
      setStepBusy(false)
    }
  }

  function startEdit(step: Step) {
    // The FOV fields are converted with the slide's MPP, so the slide must be
    // loaded (refresh() sets the steps a moment before it); and a save in
    // flight must land before the editor is retargeted (see saveEdit). The
    // Edit buttons are disabled in both cases; this is the backstop.
    if (!slide || stepSaving) return
    // Switching into another step's editor would silently replace the current
    // editState; warn first if the open editor has unsaved changes. Re-opening
    // the same step is a no-op refresh, so skip the prompt for it.
    if (editingStepId !== step.id && !confirmDiscardStepIfDirty()) return
    setSelectedStepId(step.id)
    openEditor(step)
    setMsg('')
  }

  // (Re)initialise the step editor from `step`, which it then treats as
  // saved: the baseline for the unsaved-changes guard and the revision its
  // next save expects. Also the "Reload (discard my changes)" path after a
  // conflict, with the server's copy. Disarms every canvas drawing mode.
  function openEditor(step: Step) {
    viewer.resetLastAppliedView()
    setEditingStepGone(false)
    setEditingStepId(step.id)
    const initial: EditState = {
      label: step.label || '',
      description_md: step.description_md || '',
      rotation_deg: String(step.rotation_deg ?? 0),
      ...fovEditFields(step.rotation_deg ?? 0, step.fov_um_w ?? 0, step.fov_um_h ?? 0),
      center_x: String(step.center_x ?? 0),
      center_y: String(step.center_y ?? 0),
      // The group rules hold from the start (members together, no group of
      // one), so a step stored otherwise doesn't open as already changed.
      ...normalizeGroups(
        stepPins(step).map((p) => ({
          id: p.id || makePinId(),
          x: p.x, y: p.y,
          shape: normalizePinShape(p.shape),
          color: p.color || 'red',
          rotation_deg: normalizeRotationDeg(p.rotation_deg),
          label: p.label || '',
          z: p.z,
          group_id: p.group_id || '',
        })),
        (step.shapes_l0 || []).map(normalizeShape),
      ),
      transition_mode: normalizeTransitionMode(step.transition_mode),
    }
    setEditState(initial)
    setEditBaseline(JSON.stringify(initial))
    setEditRevision(step.revision ?? null)
    setStepConflict(null)
    viewer.setPendingPin(null)
    disarmCanvas()
    setSelectedAnnotationKeys([])
    setOpenAnnotationKey(null)
    setHoverAnnotationKey(null)
    setDrawIntoGroupId(null)
  }

  // `expectedRevision` defaults to the revision the editor holds; "Overwrite
  // with mine" passes the server's current one from the conflict instead.
  async function saveEdit(stepId: number, expectedRevision: number | null = editRevision) {
    if (!editState || stepSaving) return
    // An annotation still being drawn or moved is not in the state yet.
    if (viewer.isDragging()) {
      setMsg(t('adminTour.finishDragFirst'))
      return
    }
    setMsg('')
    // A step needs a label to be saved from here (the server refuses a blank
    // one too). Steps created or restored without one stay as they are until
    // edited; this is where they have to gain one.
    if (editState.label.trim() === '') {
      setMsg(t('adminTour.labelRequired'))
      return
    }
    // Pre-validate numeric viewport fields client-side so a cleared input
    // doesn't snap to 0 (which on level-0 pixels teleports the step to the
    // slide origin) or hit the server only to come back as a generic 422.
    // center_x / center_y are Optional on StepUpdateIn: omitting them
    // leaves the existing DB value untouched. fov_um_w / fov_um_h are
    // required and must be > 0, so a missing or non-finite value is a
    // hard failure surfaced before the network round-trip.
    //
    // Guard the empty string explicitly: Number('') === 0 (which is finite),
    // so a clipped Number.isFinite() check alone would send center_x = 0 for
    // a cleared field and teleport the step to the slide origin. Treat a
    // blank center field as "omit" so the existing DB value is preserved.
    const cxStr = editState.center_x.trim()
    const cyStr = editState.center_y.trim()
    const cx = Number(cxStr)
    const cy = Number(cyStr)
    const rot = Number(editState.rotation_deg.trim())
    const fovW = Number(editState.fov_um_w.trim())
    const fovH = Number(editState.fov_um_h.trim())
    if (!Number.isFinite(rot)) {
      setMsg(t('adminTour.invalidRotation'))
      return
    }
    if (!Number.isFinite(fovW) || fovW <= 0 || !Number.isFinite(fovH) || fovH <= 0) {
      setMsg(t('adminTour.invalidFov'))
      return
    }
    // The server refuses any shape over MAX_FREEHAND_POINTS, and one refused
    // shape fails the whole save. Drawing and normalizeShape already cap
    // strokes, so this only trips if a shape reached the editor some other
    // way — name it (by its card number) rather than surface a bare 422.
    const overCap = findOverCapShape(editState.shapes_l0)
    if (overCap >= 0) {
      // A member is named by its number in its group ("#2-1").
      const shape = editState.shapes_l0[overCap]
      const number = annotationNumbers(editState.pins, editState.shapes_l0, shape.group_id || null)
        .get(annotationKey('shape', shape.id))
      setMsg(t('adminTour.shapeTooManyPoints', {
        index: number ?? overCap + 1,
        count: shape.points.length,
        max: MAX_FREEHAND_POINTS,
      }))
      return
    }
    // The fields hold physical µm; persist the stored units (identity for
    // square pixels; see lib/tourStepView).
    const fov = fovFromPhysical(slide ?? {}, rot, { w: fovW, h: fovH })
    // Persist the author's chosen transition_mode verbatim, even for the tail
    // step whose selector is greyed out. The mode governs how the viewer moves
    // OUT of this step; forward playback never reads the tail's value, but
    // clamping it to 'none' here would be destructive: it would overwrite a
    // real choice that resurfaces the moment the step gains a successor
    // (append) or is reordered out of the tail, producing a hard cut the
    // author never picked.
    // Keeping the value means no "promote the former tail" repair is needed and
    // a deliberate 'none' is never silently rewritten.
    const payload: Record<string, any> = {
      label: editState.label,
      description_md: editState.description_md,
      rotation_deg: rot,
      fov_um_w: fov.w,
      fov_um_h: fov.h,
      pins: editState.pins,
      shapes_l0: editState.shapes_l0,
      transition_mode: editState.transition_mode,
    }
    if (cxStr !== '' && Number.isFinite(cx)) payload.center_x = cx
    if (cyStr !== '' && Number.isFinite(cy)) payload.center_y = cy

    // The editor state this request persists. The editor is locked from here
    // until the answer has been applied (see savingStepId), so it shows the same
    // then.
    const submitted = JSON.stringify(editState)
    disarmCanvas()
    setSavingStepId(stepId)
    const deadline = Date.now() + STEP_SAVE_TIMEOUT_MS
    let result: StepSaveResult
    try {
      const saved = await withTimeout(STEP_SAVE_TIMEOUT_MS, (signal) =>
        adminUpdateStep(tid, stepId, payload, expectedRevision, signal))
      // Fold the saved copy in first, so the list is right even if the
      // reload below fails.
      setSteps((prev) => mergeStep(prev, saved.step))
      // The update is persisted from here on, so a failed reload is reported
      // as such — not as a failed save, which would invite a needless retry.
      const reloadError = await withTimeout(deadline - Date.now(), reloadAfterWrite)
        .catch(() => t('common.networkError'))
      result = { kind: 'saved', revision: saved.revision, reloadError }
    } catch (err) {
      const server = stepConflictOf(err)
      if (!server) {
        setSavingStepId(null)
        // Given up on, the save may still have landed. The next one then expects
        // too old a revision, and is offered the choices of a conflict.
        setMsg(err instanceof TimedOutError
          ? t('adminTour.stepSaveTimedOut', { seconds: STEP_SAVE_TIMEOUT_MS / 1000 })
          : apiErrorMessage(err, t) || t('adminTour.stepUpdateFailed'))
        return
      }
      // Changed elsewhere since this editor loaded it: nothing was saved.
      // Show the server's copy in the list; the editor keeps the user's edits.
      setSteps((prev) => mergeStep(prev, server))
      result = { kind: 'conflict', server }
    }
    setSavingStepId(null)

    // A ref: the reload may have found the step deleted elsewhere, and closed it.
    const open = editingStepIdRef.current === stepId
    const outcome = resolveStepSave(open, submitted, result)
    if (outcome.close) {
      resetEditorState()
    } else if (open) {
      if (outcome.baseline !== null) setEditBaseline(outcome.baseline)
      if (outcome.revision !== null) setEditRevision(outcome.revision)
      setStepConflict(outcome.conflict)
    }
    setMsg(t(outcome.message.key, outcome.message.params))
  }

  // "Reload (discard my changes)": restart the editor from the server's copy
  // (the 409 payload, or a newer one a refresh has fetched since), so no
  // extra round trip is needed.
  function reloadConflictedStep() {
    if (!stepConflict) return
    const local = steps.find((s) => s.id === stepConflict.id)
    const latest = local && (local.revision ?? -1) > (stepConflict.revision ?? -1) ? local : stepConflict
    setSteps((prev) => mergeStep(prev, latest))
    openEditor(latest)
    setMsg(t('adminTour.stepReloaded'))
  }

  // "Overwrite with mine": resend the editor's current state (edits made
  // since the refused save included) against the server's current revision.
  function overwriteConflictedStep(stepId: number) {
    if (!stepConflict) return
    void saveEdit(stepId, stepConflict.revision ?? null)
  }

  // Save, as the save bar or Ctrl/⌘+S asks. The bar sits away from the
  // label field, so a blank (required) label is brought into view first —
  // focusing scrolls it there; saveEdit then refuses the save with a message.
  function focusStepLabelIfBlank() {
    if (editStateRef.current && editStateRef.current.label.trim() === '') stepLabelInputRef.current?.focus()
  }
  function saveOpenStep() {
    if (editingStepId === null) return
    focusStepLabelIfBlank()
    void saveEdit(editingStepId)
  }
  const saveOpenStepRef = useRef(saveOpenStep)
  saveOpenStepRef.current = saveOpenStep
  const editorOpen = editingStepId !== null
  // Opening a step folds the others (see the step list), which moves it:
  // bring it to the top of the list, where its form has the room.
  // Its Edit button goes as it opens, and the save bar as it closes: focus
  // that went with them (a keyboard user's) moves to the open step, and
  // back to the step's Edit button, rather than to the top of the page.
  const lastEditingStepIdRef = useRef<number | null>(null)
  useEffect(() => {
    const focusLost = () => !document.activeElement || document.activeElement === document.body
    if (editingStepId === null) {
      const closed = lastEditingStepIdRef.current
      lastEditingStepIdRef.current = null
      if (closed !== null && focusLost()) {
        document.querySelector<HTMLElement>(`[data-step-edit="${closed}"]`)?.focus({ preventScroll: true })
      }
      return
    }
    lastEditingStepIdRef.current = editingStepId
    editingCardRef.current?.scrollIntoView?.({ block: 'start' })
    if (focusLost()) editingCardRef.current?.focus({ preventScroll: true })
  }, [editingStepId])
  useEffect(() => {
    if (!editorOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (!isSaveShortcut(e)) return
      // A step is open: never the browser's "Save page as…".
      e.preventDefault()
      // The metadata dialog sits over the step; its changes are its own. A
      // held key saves once.
      if (metadataOpen || e.repeat) return
      // A field that applies its value as focus leaves it (marked
      // data-commit-on-blur: a colour typed as a code) has not yet when the
      // keys are pressed in it: let it, then save what it applied. Focus goes
      // back to it. Other fields are left alone: a blur would scroll a long
      // single-line value back to its start.
      const focused = document.activeElement
      if (focused instanceof HTMLElement && focused.matches('[data-commit-on-blur]')) {
        flushSync(() => focused.blur())
        focused.focus({ preventScroll: true })
      }
      saveOpenStepRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editorOpen, metadataOpen])
  // A save closes the step, and with it the listener above: a key still held
  // would then repeat into the browser's "Save page as…". Swallow repeats.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat && isSaveShortcut(e)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function nextStepAfter(stepId: number | null): Step | null {
    if (stepId == null) return null
    const idx = sortedSteps.findIndex((st) => st.id === stepId)
    if (idx < 0 || idx + 1 >= sortedSteps.length) return null
    return sortedSteps[idx + 1]
  }

  // "Copy to next step". The server appends the items inside one write
  // transaction (and mints fresh ids for the empty ones sent here), so copies
  // racing on one target — clicked in quick succession here, or made from
  // another window — all land, and nothing else on the target is touched.
  // A client-side read-modify-write of the whole list would need a per-target
  // queue and a re-read before every copy and still lose items to other
  // tabs. Several items, a group's members included, go in one request.
  async function copyAnnotationsToNextStep(keys: string[]) {
    // The target and the items are fixed at click time: "the next step" and
    // the annotations as the author saw them. `keys` are rows of the list: a
    // group's stands for every member.
    const next = nextStepAfter(editingStepId)
    const state = editStateRef.current
    if (!next || !state || keys.length === 0) return
    const wanted = new Set(expandKeys(state.pins, state.shapes_l0, keys))
    const pins = state.pins.filter((p) => wanted.has(annotationKey('pin', p.id)))
    const shapes = state.shapes_l0.filter((sh) => wanted.has(annotationKey('shape', sh.id)))
    const count = pins.length + shapes.length
    if (count === 0) return
    // One annotation copied alone (a member taken from its group) is no
    // group in the next step. The server re-mints every group it is sent, so
    // a group copied twice becomes two groups.
    const ungrouped = count === 1
    setMsg('')
    try {
      // One write: everything lands, or nothing does.
      const res = await adminAppendStepAnnotations(tid, next.id, {
        pins: pins.map((p) => ({ ...p, id: '', ...(ungrouped ? { group_id: '' } : {}) })),
        shapes: shapes.map((sh) => normalizeShape({ ...sh, id: '', ...(ungrouped ? { group_id: '' } : {}) })),
      })
      // The response carries the updated target; mergeStep keeps the newest
      // revision, so responses arriving out of order can't drop a copy from
      // the list either. No reload needed.
      setSteps((prev) => mergeStep(prev, res.step))
    } catch (err) {
      // Coded errors (the per-step annotation cap) say what went wrong.
      setMsg(isApiCodeError(err) ? apiErrorMessage(err, t) : t('adminTour.copyToNextFailed'))
      return
    }
    if (count === 1) {
      setMsg(t(pins.length === 1 ? 'adminTour.pinCopiedToNext' : 'adminTour.shapeCopiedToNext'))
    } else {
      setMsg(t('adminTour.annot.copiedToNext', { count }))
    }
  }

  async function moveStep(stepId: number, direction: -1 | 1) {
    // The new order is derived from the current `steps` snapshot, so a second
    // click before the first reorder lands would compute from stale order and
    // clobber it. Share the create-step guard: add / duplicate also compute
    // positions from the same snapshot.
    if (stepListLocked) return
    const idx = sortedSteps.findIndex((st) => st.id === stepId)
    const target = idx + direction
    if (idx < 0 || target < 0 || target >= sortedSteps.length) return
    const ids = sortedSteps.map((st) => st.id)
    ;[ids[idx], ids[target]] = [ids[target], ids[idx]]
    setMsg('')
    setStepBusy(true)
    try {
      // Expects the tour revision the order above was computed from, so on
      // success the server holds exactly that order: apply it here instead of
      // reloading the tour.
      const res = await adminReorderSteps(tid, ids, tour?.revision)
      setSteps((prev) => applyStepOrder(prev, ids))
      adoptTourRevision(res.revision)
      setMsg(t('adminTour.stepOrderUpdated'))
    } catch (err) {
      if (!handleTourConflict(err)) setMsg(apiErrorMessage(err, t) || t('adminTour.stepReorderFailed'))
    } finally {
      setStepBusy(false)
    }
  }

  async function delStep(stepId: number) {
    if (stepListLocked || !confirm(t('adminTour.deleteStepConfirm'))) return
    setMsg('')
    let revision: number
    setStepBusy(true)
    try {
      // Expects the tour revision of the step list the user confirmed from.
      revision = (await adminDeleteStep(tid, stepId, tour?.revision)).revision
    } catch (err) {
      if (!handleTourConflict(err)) setMsg(apiErrorMessage(err, t) || t('adminTour.stepDeleteFailed'))
      return
    } finally {
      setStepBusy(false)
    }
    // As things stand now, not at the click: a step picked or opened for
    // editing while the delete was out is left alone.
    setSelectedStepId((cur) => (cur === stepId ? null : cur))
    // If the deleted step is being edited, drop the editor state so its
    // stale pins/shapes don't keep rendering as ghost overlays on top of
    // whichever step ends up selected next.
    if (editingStepIdRef.current === stepId) resetEditorState()
    // The server renumbered the remaining steps 1..n in their order; the
    // expected revision guarantees that is this list minus the step.
    setSteps((prev) => applyStepOrder(prev, sortedSteps.map((st) => st.id).filter((id) => id !== stepId)))
    adoptTourRevision(revision)
  }

  async function changeVisibility(target: Visibility) {
    if (!tour || tourWriteBusy) return
    const current = visibilityOf(tour)
    if (target === current) return
    setMsg('')
    setVisBusy(true)
    // The calls expect the revision this editor loaded, threaded from one to
    // the next (see tourVisibilityApi); `vis.revision()` is the latest.
    const vis = tourVisibilityApi(tid, tour.revision)
    // Adopt the server-confirmed flags and the revision the calls produced.
    const adopt = (flags: { is_published: boolean; unlisted: boolean }) =>
      setTour((prev) => (prev ? { ...prev, ...flags, revision: vis.revision() ?? prev.revision } : prev))
    try {
      const r = await applyVisibility(
        { is_published: tour.is_published, unlisted: tour.unlisted },
        target,
        vis.api,
      )
      adopt({ is_published: r.is_published, unlisted: r.unlisted })
    } catch (err) {
      if (err instanceof VisibilityError) {
        adopt({ is_published: err.partial.is_published, unlisted: err.partial.unlisted })
      }
      const cause = err instanceof VisibilityError ? err.cause : err
      const current = tourConflictOf(cause)
      if (current) {
        // The flags this choice was computed from were stale (changed in
        // another window, or by the slide's unpublish cascade); show the
        // server's state to choose from again.
        applyTourDetail(current)
        setMsg(t('adminTour.apiErr.tourConflict'))
        return
      }
      // Server returns 409 when trying to publish a tour while its parent
      // slide is still a draft. Surface the actionable message instead of the
      // raw error so the admin knows to publish the slide first.
      if (/parent slide is a draft/i.test((cause as Error)?.message || '')) {
        setMsg(t('adminTour.publishRequiresSlidePublished'))
      } else {
        setMsg(apiErrorMessage(cause, t) || t('adminTour.publishFailed'))
      }
      // Resync from server truth in case a call's outcome is unknown (a
      // dropped connection); best effort — the message above already says
      // what failed.
      await reloadAfterWrite()
    } finally {
      setVisBusy(false)
    }
  }

  async function saveTitle() {
    if (editingTitle == null || titleSavingRef.current || tourWriteBusy) return
    const title = editingTitle.trim()
    if (!title) {
      setMsg(t('adminTour.titleRequired'))
      return
    }
    setMsg('')
    titleSavingRef.current = true
    setTitleSaving(true)
    try {
      // The response carries the whole saved tour (new revision included);
      // a title change touches nothing else, so no reload.
      const res = await adminUpdateTour(tid, { title }, tour?.revision)
      setTour(res.tour)
      setEditingTitle(null)
      setTitleConflict(null)
    } catch (err) {
      const current = tourConflictOf(err)
      if (current) {
        // The tour changed elsewhere since this editor loaded it. Keep the
        // typed title open, adopt the server's tour (so an explicit retry
        // expects its current revision) and show what the title is now; the
        // banner offers to drop the edit or save it over theirs.
        applyTourDetail(current)
        setTitleConflict(current.tour.title)
        return
      }
      setMsg(apiErrorMessage(err, t) || t('adminTour.titleUpdateFailed'))
    } finally {
      titleSavingRef.current = false
      setTitleSaving(false)
    }
  }

  function closeTitleEditor() {
    // Closing mid-save would not stop it: the title still changes.
    if (titleSavingRef.current) return
    setEditingTitle(null)
    setTitleConflict(null)
    setMsg('')
  }

  async function deleteTour() {
    if (stepListLocked) return
    // Surface impact: deleting a tour cascades to all steps and removes the
    // on-disk asset directory (admin_tours.py:admin_delete_tour). Show those
    // counts in the confirm so a slip on the delete button can't silently
    // wipe out a tour with dozens of edited steps or uploaded assets.
    if (!confirm(t('adminTour.deleteTourConfirm', {
      title: tour?.title || '',
      stepCount: steps.length,
      assetCount: assets.length,
    }))) return
    await deleteTourRequest.run(async () => {
      try {
        await adminDeleteTour(tid)
        // Replace this page's entry: Back must not reopen the deleted tour.
        leaveEditor(() => nav('/admin/dashboard', { replace: true }))
      } catch (err: any) {
        setMsg(apiErrorMessage(err, t) || t('adminTour.deleteTourFailed'))
      }
    })
  }

  function insertMarkdownToEditor(md: string): boolean {
    if (!editState || stepSaving) return false
    const curr = editState.description_md || ''
    const joiner = curr && !curr.endsWith('\n') ? '\n\n' : ''
    setEditState({ ...editState, description_md: `${curr}${joiner}${md}` })
    return true
  }

  return (
    <div style={layout.container}>
      <div style={layout.main}>
        {navOpen ? (
        <div style={{ position: 'absolute', top: 60, left: 10, zIndex: 10, background: 'rgba(255,255,255,0.92)', padding: '6px 30px 6px 10px', borderRadius: 10, display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 'calc(100% - 20px)' }}>
          <button
            type="button"
            onClick={() => setNavOpen(false)}
            title={t('adminTour.collapseNav')}
            aria-label={t('adminTour.collapseNav')}
            aria-expanded
            style={{ position: 'absolute', top: 4, right: 4, width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--color-surface-muted)', border: '1px solid var(--color-border-strong)', cursor: 'pointer', color: 'var(--color-text)', fontSize: 16, fontWeight: 700, lineHeight: 1, padding: 0, borderRadius: '50%', boxShadow: 'var(--shadow-sm)' }}
          >
            −
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Link
              to="/admin/dashboard"
              onClick={(e) => {
                // A modified click opens a new tab and leaves the editor as is.
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                e.preventDefault()
                if (confirmDiscardIfDirty()) leaveEditor(() => nav('/admin/dashboard'))
              }}
            >
              {t('admin.dashboard')}
            </Link>
            {editingTitle === null ? (
              <>
                <span style={{ fontWeight: 800 }}>{tour?.title || ''}</span>
                <button type="button" onClick={() => setEditingTitle(tour?.title || '')} disabled={!tour}>{t('adminTour.editTitle')}</button>
              </>
            ) : (
              <>
                <input
                  value={editingTitle}
                  autoFocus
                  readOnly={tourWriteBusy}
                  aria-busy={titleSaving}
                  maxLength={255}
                  onChange={(e) => setEditingTitle(e.target.value)}
                  onKeyDown={(e) => {
                    // The Enter / Escape of an IME conversion belongs to it.
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter') { e.preventDefault(); saveTitle() }
                    else if (e.key === 'Escape') { e.preventDefault(); closeTitleEditor() }
                  }}
                  style={{ fontWeight: 700, minWidth: 200 }}
                />
                <button type="button" onClick={saveTitle} disabled={tourWriteBusy}>{t('adminTour.saveTitle')}</button>
                <button type="button" onClick={closeTitleEditor} disabled={titleSaving}>{t('adminTour.cancel')}</button>
              </>
            )}
          </div>
          {editingTitle !== null && titleConflict !== null && (
            <ConflictBanner
              message={t('adminTour.titleConflict', { title: titleConflict })}
              reloadLabel={t('adminTour.conflictReload')}
              overwriteLabel={t('adminTour.conflictOverwrite')}
              // The tour was already adopted from the 409, so dropping the
              // edit is just closing the input, and saving again expects the
              // server's current revision.
              onReload={closeTitleEditor}
              onOverwrite={saveTitle}
              disabled={tourWriteBusy}
            />
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <VisibilitySelect
              size="sm"
              ariaLabel={t('adminDash.visLabel')}
              value={tour ? visibilityOf(tour) : 'draft'}
              labels={{
                draft: t('adminDash.visDraft'),
                unlisted: t('adminDash.visLinkOnly'),
                public: t('adminDash.visPublic'),
              }}
              disabled={!tour || tourWriteBusy}
              linkOnlyTitle={t('adminDash.linkOnlyHint')}
              onChange={changeVisibility}
            />
            <button
              type="button"
              onClick={() => setMetadataOpen(true)}
              // Its save sends the tour revision too.
              disabled={!tour || !slide || tourWriteBusy}
              title={t('adminTour.metadataTitle')}
            >
              {(() => {
                const n = Object.values(tour?.attributes || {}).reduce((sum, vals) => sum + vals.length, 0)
                return n > 0 ? `${t('adminTour.metadata')} (${n})` : t('adminTour.metadata')
              })()}
            </button>
            {tour?.slide_id && (
              <LinkButton
                size="sm"
                variant="secondary"
                to={`/slides/${tour.slide_public_id}/tours/${tour.public_id}?from=admin`}
                {...adminPreviewLinkProps}
                title={tour.is_published ? undefined : t('adminDash.openViewerDraftHint')}
              >
                {tour.is_published ? t('adminTour.previewTour') : t('adminTour.previewTourDraft')}
              </LinkButton>
            )}
            <button onClick={deleteTour} disabled={!tour || stepListLocked}>{t('adminTour.deleteTour')}</button>
            {tour?.is_published && tour?.slide_public_id && tour?.public_id && (() => {
              // 1-based position of the selected step within the ordered list,
              // or 0 when no step is selected (→ plain tour URL). Step 1 also
              // yields the plain tour URL (see TourPublicUrl).
              const selectedStepNumber = selectedStepId
                ? sortedSteps.findIndex((s) => s.id === selectedStepId) + 1
                : 0
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    {selectedStepNumber > 1
                      ? t('adminTour.stepLinkLabel', { step: selectedStepNumber })
                      : t('adminTour.tourLinkLabel')}
                  </span>
                  <TourPublicUrl
                    slidePublicId={tour.slide_public_id}
                    tourPublicId={tour.public_id}
                    stepNumber={selectedStepNumber || undefined}
                  />
                </div>
              )
            })()}
          </div>
        </div>
        ) : (
          <button
            type="button"
            onClick={() => setNavOpen(true)}
            title={t('adminTour.expandNav')}
            aria-label={t('adminTour.expandNav')}
            aria-expanded={false}
            style={{ position: 'absolute', top: 60, left: 10, zIndex: 10, background: 'rgba(255,255,255,0.82)', border: 'none', borderRadius: 5, cursor: 'pointer', color: 'rgba(0,0,0,0.85)', padding: '4px 8px', lineHeight: 1, display: 'flex', alignItems: 'center', gap: 6, boxShadow: 'var(--shadow-sm)', maxWidth: 'calc(100% - 20px)' }}
          >
            <span aria-hidden style={{ fontSize: 14 }}>☰</span>
            {tour?.title && (
              <span style={{ maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, fontWeight: 600 }}>{tour.title}</span>
            )}
          </button>
        )}
        <div
          ref={viewer.viewerDivRef}
          className="osd-with-adjust"
          style={{
            width: '100%',
            height: '100%',
            cursor: viewer.moving ? 'move' : undefined,
            ['--osd-filter' as any]: cssFilterString(imageAdjust),
          }}
        />
        {viewer.loadError && (
          <div style={{
            position: 'absolute', top: 12, left: 12, right: 12, zIndex: 20,
            background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)',
            padding: '8px 12px', borderRadius: 6, fontSize: 13,
          }}>
            {t(viewer.loadError)}
          </div>
        )}
        <div ref={viewer.scaleBarDivRef as any}></div>
        <DebugToggle enabled={debugMode} onToggle={toggleDebug} />
        {/* Placing a pin or a shape shows the coordinates too, debug mode or not. */}
        {(debugMode || viewer.addingPin || !!viewer.addingShape) && <MouseCoordsOverlay coords={viewer.mouseCoords} />}
        <ImageAdjustControls
          value={imageAdjust}
          onChange={setImageAdjust}
          baseline={imageAdjustFromSlide(slide)}
          canSavePreset={isManagerOrAboveFromToken()}
          onSavePreset={async (v) => {
            if (!slide) return
            const res = await adminSaveSlideImageAdjust(slide.id, v)
            // Fold the persisted preset back into the in-memory slide so the
            // baseline (reset target / "modified" dot) updates without a reload.
            setSlide((prev) => prev ? {
              ...prev,
              image_adjust_brightness: res.image_adjust_brightness,
              image_adjust_contrast: res.image_adjust_contrast,
              image_adjust_saturation: res.image_adjust_saturation,
            } : prev)
          }}
        />
      </div>

      <aside style={layout.aside}>
        <div style={{ padding: 12, borderBottom: '1px solid var(--color-border)' }}>
          <div style={{ fontSize: 12, opacity: 0.8 }}>{t('adminTour.slideId', { id: tour?.slide_id || '' })}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button onClick={addStepFromCurrentView} disabled={stepListLocked}>{selectedStepId ? t('adminTour.insertAfterSelected') : t('adminTour.addStepFromView')}</button>
          </div>
          {selected && <div style={{ fontSize: 12, marginTop: 6, opacity: 0.85 }}>{t('adminTour.selectedStep', { order: selected.order, label: selected.label || t('adminTour.untitledItem') })}</div>}
          {viewer.pendingPin && <div style={{ fontSize: 12, marginTop: 6 }}>{t('adminTour.pinSelected', { x: viewer.pendingPin.x.toFixed(0), y: viewer.pendingPin.y.toFixed(0) })}</div>}
          {msg && <div style={{ fontSize: 12, marginTop: 6, opacity: 0.8 }}>{msg}</div>}
          {loadFailed && (
            <button type="button" onClick={() => { setMsg(''); setReloadKey((k) => k + 1) }} style={{ marginTop: 6 }}>
              {t('adminDash.retry')}
            </button>
          )}
          {editingStepGone && <div role="status" style={{ fontSize: 12, marginTop: 6, opacity: 0.8 }}>{t('adminTour.editingStepGone')}</div>}
          <div style={{ fontSize: 12, marginTop: 8, opacity: 0.7 }}>
            {t('adminTour.tip')}
          </div>
        </div>

        <div className="overscroll-panel" style={{ flex: 1, overflow: 'auto', padding: 12 }}>
          <TourAssetsPanel
            tourId={tid}
            tourPublicId={tour?.public_id ?? ''}
            assets={assets}
            setAssets={setAssets}
            maxBytes={assetMaxBytes}
            onInsertMarkdown={insertMarkdownToEditor}
            editorOpen={editState !== null}
            insertLocked={stepSaving}
          />

          <h3 style={{ marginTop: 18 }}>{t('adminTour.stepsTitle')}</h3>
          {sortedSteps.map((s, idx) => {
            // While a step is open, the others fold to one line each so the
            // open one isn't lost between them; their actions stay at hand.
            const compact = editingStepId !== null && editingStepId !== s.id
            return (
            <div
              key={s.id}
              ref={editingStepId === s.id ? editingCardRef : undefined}
              {...(editingStepId === s.id ? { role: 'group', 'aria-labelledby': `step-title-${s.id}`, tabIndex: -1 } : {})}
              onClick={() => { setSelectedStepId(s.id); viewer.jumpToStep(s) }}
              style={{
                border: selectedStepId === s.id ? '2px solid var(--color-brand-600)' : '1px solid var(--color-border)',
                borderRadius: compact ? 8 : 10,
                padding: compact ? '4px 8px' : 10,
                marginBottom: compact ? 6 : 10,
                cursor: 'pointer',
                scrollMarginTop: 8,
                ...(compact ? { fontSize: 13 } : {}),
              }}
            >
              <div style={{ display: 'flex', gap: compact ? 4 : 8, alignItems: 'center' }}>
                <div id={`step-title-${s.id}`} style={{
                  fontWeight: compact ? 600 : 800,
                  ...(compact ? { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } : {}),
                }} title={compact ? `${s.order}. ${s.label}` : undefined}>{s.order}. {s.label}</div>
                <button style={{ marginLeft: 'auto' }} onClick={(e) => { e.stopPropagation(); moveStep(s.id, -1) }} disabled={stepListLocked || idx === 0}>↑</button>
                <button onClick={(e) => { e.stopPropagation(); moveStep(s.id, 1) }} disabled={stepListLocked || idx === sortedSteps.length - 1}>↓</button>
                <button onClick={(e) => { e.stopPropagation(); duplicateStep(s) }} disabled={stepListLocked}>{t('adminTour.duplicate')}</button>
                {/* The inline editor already carries Save/Cancel; re-showing
                    Edit for the open step only invites a silent re-init that
                    discards in-progress changes. */}
                {editingStepId !== s.id && (
                  <button data-step-edit={s.id} onClick={(e) => { e.stopPropagation(); startEdit(s) }} disabled={!slide || stepSaving}>{t('adminTour.edit')}</button>
                )}
                <button onClick={(e) => { e.stopPropagation(); delStep(s.id) }} disabled={stepListLocked}>{t('adminTour.delete')}</button>
              </div>

              {compact ? null : editingStepId === s.id && editState ? (
                <ColorDraftContext.Provider value={reportColorDraft}>
                  <LockFieldset locked={stepSaving}>
                    <TourStepEditForm
                      editState={editState}
                      setEditState={setEditState}
                      hasNext={nextStepAfter(s.id) !== null}
                      addingPin={viewer.addingPin}
                      setAddingPin={viewer.setAddingPin}
                      pendingPinShape={pendingPinShape}
                      setPendingPinShape={setPendingPinShape}
                      addingShape={viewer.addingShape}
                      setAddingShape={viewer.setAddingShape}
                      cancelDraft={viewer.cancelDraft}
                      movingKeys={viewer.moving}
                      setMovingKeys={setMovingAnnotations}
                      selectedKeys={selectedAnnotationKeys}
                      setSelectedKeys={setSelectedAnnotationKeys}
                      openKey={openAnnotationKey}
                      setOpenKey={setOpenAnnotationKey}
                      onCopyToNext={(keys) => { void copyAnnotationsToNextStep(keys) }}
                      drawIntoGroup={drawIntoGroupId}
                      onHoverKey={setHoverAnnotationKey}
                      revealNonce={annotationReveal}
                      setDrawIntoGroup={setDrawIntoGroupId}
                      pixelSize={(slide && slidePixelSize(slide)) || { x: FALLBACK_MPP, y: FALLBACK_MPP }}
                      lengthEstimated={!!slide && !slidePixelSize(slide)}
                      onApplyCurrentView={applyCurrentViewToEdit}
                      labelInputRef={stepLabelInputRef}
                      fovEstimated={!!slide && !slidePixelSize(slide)}
                    />
                  </LockFieldset>
                </ColorDraftContext.Provider>
              ) : (
                <>
                  <div style={{ fontSize: 12, opacity: 0.8, marginTop: 6 }}>
                    {(() => {
                      // Physical µm, matching the editor's FOV fields (lib/tourStepView).
                      const fov = fovToPhysical(slide ?? {}, s.rotation_deg, { w: s.fov_um_w, h: s.fov_um_h })
                      return t('adminTour.stepMetrics', { centerX: Math.round(s.center_x), centerY: Math.round(s.center_y), fovW: Math.round(fov.w), fovH: Math.round(fov.h), rot: s.rotation_deg })
                    })()}
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <SafeMarkdown markdown={s.description_md || ''} adminImages />
                  </div>
                </>
              )}
            </div>
            )
          })}
        </div>

        {editingStep && editState && (
          <TourEditSaveBar
            stepName={`${editingStep.order}. ${editState.label.trim() || editingStep.label || t('adminTour.untitledItem')}`}
            dirty={stepDirty}
            saving={stepSaving}
            conflict={stepConflict !== null && stepConflict.id === editingStep.id}
            onJump={() => editingCardRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })}
            onSave={saveOpenStep}
            onCancel={() => {
              // Warn before discarding unsaved changes (stepDirty compares
              // against the snapshot taken at startEdit so brand-new
              // pins / shapes / text edits don't get tossed silently).
              if (!confirmDiscardStepIfDirty()) return
              resetEditorState()
            }}
            onReloadConflict={reloadConflictedStep}
            onOverwriteConflict={() => { focusStepLabelIfBlank(); overwriteConflictedStep(editingStep.id) }}
          />
        )}

        <div style={{ borderTop: '1px solid var(--color-border)', padding: 10, fontSize: 12, opacity: 0.75 }}>
          {t('adminTour.sanitizedFooter')}
        </div>
      </aside>
      {metadataOpen && tour && slide && (
        <TourMetadataModal
          tour={tour}
          slideAttributes={slide.attributes || {}}
          onSaved={(saved) => { setTour(saved); setMsg(t('adminTour.metadataSaved')) }}
          onConflict={applyTourDetail}
          onClose={() => setMetadataOpen(false)}
          onDirtyChange={setMetadataDirty}
        />
      )}
    </div>
  )
}
