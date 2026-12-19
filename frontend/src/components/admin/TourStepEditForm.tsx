import React from 'react'
import SafeMarkdown from '../SafeMarkdown'
import TourAnnotationList, { type AnnotationListProps } from './TourAnnotationList'
import type { TransitionMode } from '../../lib/api'
import { useI18n } from '../../lib/i18n'
import { FALLBACK_MPP } from '../../lib/tourStepView'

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
    <fieldset style={{
      border: '1px solid var(--color-border)',
      borderRadius: 10,
      padding: '4px 10px 10px',
      marginTop: 10,
    }}>
      <legend style={{
        fontSize: 10,
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        padding: '0 4px',
        opacity: 0.55,
      }}>
        {title}
      </legend>
      {children}
    </fieldset>
  )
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
  selectedKeys,
  setSelectedKeys,
  openKey,
  setOpenKey,
  onCopyToNext,
  onApplyCurrentView,
  labelInputRef,
  fovEstimated,
}: Props) {
  const { t } = useI18n()
  const labelHintId = React.useId()
  // A label is required to save (AdminTourEditor.saveEdit refuses a blank
  // one). Flagged from the moment the editor opens, so a step stored without
  // a label shows what it needs before Save is tried.
  const labelMissing = editState.label.trim() === ''

  return (
    <div style={{ marginTop: 10 }} onClick={(e) => e.stopPropagation()}>

      {/* ── Viewport ─────────────────────────────────────────── */}
      <Section title={t('adminTour.section.viewport')}>
        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: '1fr 1fr' }}>
          <div>
            <label style={{ fontSize: 12 }}>{t('adminTour.label')}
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
                style={{ width: '100%', ...(labelMissing ? { borderColor: 'var(--color-danger-fg)' } : {}) }}
              />
            </label>
            {labelMissing && (
              <div id={labelHintId} style={{ marginTop: 2, fontSize: 11, color: 'var(--color-danger-fg)' }}>
                {t('adminTour.labelRequired')}
              </div>
            )}
          </div>
          <label style={{ fontSize: 12 }}>{t('adminTour.rotation')}
            <input type="number" value={editState.rotation_deg} onChange={(e) => setEditState({ ...editState, rotation_deg: e.target.value })} style={{ width: '100%' }} />
          </label>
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
        </div>
        <div style={{ marginTop: 8 }}>
          <button type="button" onClick={onApplyCurrentView} title={t('adminTour.applyCurrentViewTitle')}>
            {t('adminTour.applyCurrentView')}
          </button>
        </div>
      </Section>

      {/* ── Transition ───────────────────────────────────────── */}
      <Section title={t('adminTour.section.transition')}>
        <label
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            fontSize: 12,
            opacity: hasNext ? 1 : 0.5,
            cursor: hasNext ? 'pointer' : 'not-allowed',
          }}
          title={hasNext ? t('adminTour.transitionModeTitle') : t('adminTour.transitionModeLastStep')}
        >
          <span>{t('adminTour.transitionMode')}</span>
          <select
            value={hasNext ? editState.transition_mode : 'none'}
            disabled={!hasNext}
            onChange={(e) =>
              setEditState({ ...editState, transition_mode: e.target.value as TransitionMode })
            }
            style={{ fontSize: 12, padding: '4px 6px' }}
          >
            <option value="none">{t('adminTour.transitionMode.none')}</option>
            <option value="smooth">{t('adminTour.transitionMode.smooth')}</option>
            <option value="smooth_zoom">{t('adminTour.transitionMode.smoothZoom')}</option>
          </select>
        </label>
      </Section>

      {/* ── Annotations (pins and shapes, one list) ─────────── */}
      <Section title={`${t('adminTour.section.annotations')} (${editState.pins.length + (editState.shapes_l0 || []).length})`}>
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
          selectedKeys={selectedKeys}
          setSelectedKeys={setSelectedKeys}
          openKey={openKey}
          setOpenKey={setOpenKey}
          onCopyToNext={onCopyToNext}
        />
      </Section>

      {/* ── Description (Markdown) ───────────────────────────── */}
      <Section title={t('adminTour.section.description')}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.65, marginBottom: 4 }}>{t('adminTour.markdownEditor')}</div>
            <textarea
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
      </Section>

    </div>
  )
}
