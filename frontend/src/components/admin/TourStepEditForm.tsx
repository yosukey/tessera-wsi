import React from 'react'
import SafeMarkdown from '../SafeMarkdown'
import TourAnnotationList, { type AnnotationListProps } from './TourAnnotationList'
import type { TransitionMode } from '../../lib/api'
import { useI18n } from '../../lib/i18n'
import { FALLBACK_MPP } from '../../lib/tourStepView'
import { useCollapsedPanel, type TourEditorPanel } from '../../lib/admin/tourEditorPanels'

// The annotation list's props pass straight through (see TourAnnotationList).
interface Props extends AnnotationListProps {
  onApplyCurrentView: () => void
  // The label field, so the editor's Save can bring a blank (required) label
  // into view: Save sits in the sidebar's save bar, away from the field.
  labelInputRef?: React.Ref<HTMLInputElement>
  // The slide records no MPP, so the FOV fields are µm under an assumed
  // FALLBACK_MPP (lib/tourStepView), not a measured size: say so.
  fovEstimated: boolean
}

// Mirrors services/.../schemas.py:_MAX_STEP_DESCRIPTION_LEN. Used as the
// textarea's hard cap so the editor refuses oversize input up front instead
// of round-tripping a 65k+ payload only to get a generic 422 back.
const STEP_DESCRIPTION_MAX_LEN = 65536

// Fieldset-style section wrapper with a small uppercase legend.
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset style={sectionStyle}>
      <legend style={legendStyle}>{title}</legend>
      {children}
    </fieldset>
  )
}

// A Section the author can fold away; the choice is remembered in this
// browser (lib/admin/tourEditorPanels). Folded, its contents are not rendered.
// A new non-empty `reveal` unfolds it: something inside was asked for (an
// annotation picked on the canvas).
function FoldableSection({ panel, title, reveal = '', children }: {
  panel: TourEditorPanel
  title: string
  reveal?: string
  children: React.ReactNode
}) {
  const [collapsed, toggle] = useCollapsedPanel(panel)
  const bodyId = React.useId()
  const lastReveal = React.useRef(reveal)
  React.useEffect(() => {
    if (reveal && reveal !== lastReveal.current && collapsed) toggle()
    lastReveal.current = reveal
  }, [reveal, collapsed, toggle])
  return (
    <fieldset style={{ ...sectionStyle, ...(collapsed ? { paddingBottom: 4 } : {}) }}>
      <legend style={{ ...legendStyle, opacity: 1 }}>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          style={{
            background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
            font: 'inherit', letterSpacing: 'inherit', textTransform: 'inherit', color: 'inherit',
            display: 'inline-flex', alignItems: 'center', gap: 4,
          }}
        >
          <span aria-hidden style={{ opacity: 0.55 }}>{collapsed ? '▸' : '▾'}</span>
          <span style={{ opacity: 0.55 }}>{title}</span>
        </button>
      </legend>
      {!collapsed && <div id={bodyId}>{children}</div>}
    </fieldset>
  )
}

const sectionStyle: React.CSSProperties = {
  border: '1px solid var(--color-border)',
  borderRadius: 10,
  padding: '4px 10px 10px',
  marginTop: 10,
  // A fieldset is otherwise never narrower than its widest unbroken line (a
  // long annotation label, cut short with an ellipsis): on a phone that
  // pushed the section past the screen's edge.
  minWidth: 0,
}

const legendStyle: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  padding: '0 4px',
  opacity: 0.55,
}

// "12,345" from an editor field (a string), or "—" while it holds no number.
function rounded(v: string, digits = 0): string {
  const n = Number(v)
  if (v.trim() === '' || !Number.isFinite(n)) return '—'
  const f = 10 ** digits
  return String(Math.round(n * f) / f)
}

export default function TourStepEditForm({
  editState,
  setEditState,
  hasNext,
  addingPin,
  setAddingPin,
  pendingPinShape,
  setPendingPinShape,
  addingShape,
  setAddingShape,
  cancelDraft,
  movingKeys,
  setMovingKeys,
  selectedKeys,
  setSelectedKeys,
  openKey,
  setOpenKey,
  onCopyToNext,
  drawIntoGroup,
  setDrawIntoGroup,
  pixelSize,
  lengthEstimated,
  onHoverKey,
  revealNonce = 0,
  onApplyCurrentView,
  labelInputRef,
  fovEstimated,
}: Props) {
  const { t } = useI18n()
  const labelHintId = React.useId()
  const descriptionId = React.useId()
  const numbersId = React.useId()
  // The view's numbers are rarely typed (Apply Current View sets them), so
  // they stay behind a toggle, with a one-line summary in their place.
  const [numbersOpen, setNumbersOpen] = React.useState(false)
  // A label is required to save (AdminTourEditor.saveEdit refuses a blank
  // one). Flagged from the moment the editor opens, so a step stored without
  // a label shows what it needs before Save is tried.
  const labelMissing = editState.label.trim() === ''
  const annotationCount = editState.pins.length + (editState.shapes_l0 || []).length

  return (
    <div style={{ marginTop: 10 }} onClick={(e) => e.stopPropagation()}>

      {/* ── Label ────────────────────────────────────────────── */}
      <div>
        <label style={{ fontSize: 12, fontWeight: 600 }}>{t('adminTour.label')}
          <span aria-hidden="true" style={{ color: 'var(--color-danger-fg)', marginLeft: 2 }}>*</span>
          {/* Mirrors the Step.label column width the server enforces. */}
          <input
            ref={labelInputRef}
            value={editState.label}
            maxLength={255}
            required
            aria-invalid={labelMissing}
            aria-describedby={labelMissing ? labelHintId : undefined}
            onChange={(e) => setEditState({ ...editState, label: e.target.value })}
            style={{ width: '100%', marginTop: 2, ...(labelMissing ? { borderColor: 'var(--color-danger-fg)' } : {}) }}
          />
        </label>
        {labelMissing && (
          <div id={labelHintId} style={{ marginTop: 2, fontSize: 11, color: 'var(--color-danger-fg)' }}>
            {t('adminTour.labelRequired')}
          </div>
        )}
      </div>

      {/* ── Viewport ─────────────────────────────────────────── */}
      <Section title={t('adminTour.section.viewport')}>
        <div style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
          {t('adminTour.viewSummary', {
            centerX: rounded(editState.center_x),
            centerY: rounded(editState.center_y),
            fovW: rounded(editState.fov_um_w),
            fovH: rounded(editState.fov_um_h),
            rot: rounded(editState.rotation_deg, 1),
          })}
          {fovEstimated && (
            <span title={t('adminTour.fovEstimatedHint', { mpp: FALLBACK_MPP })} style={{ marginLeft: 6, color: 'var(--color-text-muted)' }}>
              ({t('adminTour.fovEstimatedShort')})
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
          <button type="button" onClick={onApplyCurrentView} title={t('adminTour.applyCurrentViewTitle')}>
            {t('adminTour.applyCurrentView')}
          </button>
          <button
            type="button"
            onClick={() => setNumbersOpen((v) => !v)}
            aria-expanded={numbersOpen}
            aria-controls={numbersId}
          >
            {t('adminTour.editNumbers')} {numbersOpen ? '▾' : '▸'}
          </button>
        </div>
        {numbersOpen && (
          <div id={numbersId} style={{ display: 'grid', gap: 8, gridTemplateColumns: '1fr 1fr', marginTop: 8 }}>
            <label style={{ fontSize: 12 }}>{t('adminTour.fovWidth')}
              <input type="number" value={editState.fov_um_w} onChange={(e) => setEditState({ ...editState, fov_um_w: e.target.value })} style={{ width: '100%' }} />
            </label>
            <label style={{ fontSize: 12 }}>{t('adminTour.fovHeight')}
              <input type="number" value={editState.fov_um_h} onChange={(e) => setEditState({ ...editState, fov_um_h: e.target.value })} style={{ width: '100%' }} />
            </label>
            {fovEstimated && (
              <div style={{ gridColumn: '1 / -1', fontSize: 11, color: 'var(--color-text-muted)' }}>
                {t('adminTour.fovEstimatedHint', { mpp: FALLBACK_MPP })}
              </div>
            )}
            <label style={{ fontSize: 12 }}>{t('adminTour.centerX')}
              <input type="number" value={editState.center_x} onChange={(e) => setEditState({ ...editState, center_x: e.target.value })} style={{ width: '100%' }} />
            </label>
            <label style={{ fontSize: 12 }}>{t('adminTour.centerY')}
              <input type="number" value={editState.center_y} onChange={(e) => setEditState({ ...editState, center_y: e.target.value })} style={{ width: '100%' }} />
            </label>
            <label style={{ fontSize: 12 }}>{t('adminTour.rotation')}
              <input type="number" value={editState.rotation_deg} onChange={(e) => setEditState({ ...editState, rotation_deg: e.target.value })} style={{ width: '100%' }} />
            </label>
          </div>
        )}
      </Section>

      {/* ── Transition (one line) ────────────────────────────── */}
      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          marginTop: 10,
          padding: '0 4px',
          fontSize: 12,
          opacity: hasNext ? 1 : 0.5,
          cursor: hasNext ? 'pointer' : 'not-allowed',
        }}
        title={hasNext ? t('adminTour.transitionModeTitle') : t('adminTour.transitionModeLastStep')}
      >
        <span style={{ flexShrink: 0 }}>{t('adminTour.transitionMode')}</span>
        <select
          value={hasNext ? editState.transition_mode : 'none'}
          disabled={!hasNext}
          onChange={(e) =>
            setEditState({ ...editState, transition_mode: e.target.value as TransitionMode })
          }
          style={{ fontSize: 12, padding: '3px 6px', flex: 1, minWidth: 0 }}
        >
          <option value="none">{t('adminTour.transitionMode.none')}</option>
          <option value="smooth">{t('adminTour.transitionMode.smooth')}</option>
          <option value="smooth_zoom">{t('adminTour.transitionMode.smoothZoom')}</option>
        </select>
      </label>

      {/* ── Annotations (pins and shapes, one list) ─────────── */}
      <FoldableSection
        panel="annotations"
        title={`${t('adminTour.section.annotations')} (${annotationCount})`}
        reveal={openKey || selectedKeys.length > 0 ? `${openKey ?? ''}|${selectedKeys.join(',')}|${revealNonce}` : ''}
      >
        <TourAnnotationList
          editState={editState}
          setEditState={setEditState}
          hasNext={hasNext}
          addingPin={addingPin}
          setAddingPin={setAddingPin}
          pendingPinShape={pendingPinShape}
          setPendingPinShape={setPendingPinShape}
          addingShape={addingShape}
          setAddingShape={setAddingShape}
          cancelDraft={cancelDraft}
          movingKeys={movingKeys}
          setMovingKeys={setMovingKeys}
          selectedKeys={selectedKeys}
          setSelectedKeys={setSelectedKeys}
          openKey={openKey}
          setOpenKey={setOpenKey}
          onCopyToNext={onCopyToNext}
          drawIntoGroup={drawIntoGroup}
          setDrawIntoGroup={setDrawIntoGroup}
          pixelSize={pixelSize}
          lengthEstimated={lengthEstimated}
          onHoverKey={onHoverKey}
          revealNonce={revealNonce}
        />
      </FoldableSection>

      {/* ── Description (Markdown) ───────────────────────────── */}
      <FoldableSection panel="description" title={t('adminTour.section.description')}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label htmlFor={descriptionId} style={{ display: 'block', fontSize: 11, fontWeight: 600, opacity: 0.65, marginBottom: 4 }}>
              {t('adminTour.markdownEditor')}
            </label>
            <textarea
              id={descriptionId}
              value={editState.description_md}
              maxLength={STEP_DESCRIPTION_MAX_LEN}
              onChange={(e) => setEditState({ ...editState, description_md: e.target.value })}
              style={{ width: '100%', minHeight: 170, fontFamily: 'monospace' }}
            />
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.65, marginBottom: 4 }}>{t('adminTour.previewSanitized')}</div>
            <div style={{ border: '1px solid var(--color-border)', borderRadius: 8, minHeight: 170, padding: 8, overflow: 'auto' }}>
              <SafeMarkdown markdown={editState.description_md} adminImages />
            </div>
          </div>
        </div>
      </FoldableSection>

    </div>
  )
}
