import React from 'react'
import ConflictBanner from './ConflictBanner'
import { useI18n } from '../../lib/i18n'

interface Props {
  // "3. Label" of the step being edited.
  stepName: string
  // The open editor holds changes that are not saved.
  dirty: boolean
  // That step's save request is in flight: Save is disabled so a second
  // request can't overlap it. The fields stay editable meanwhile.
  saving: boolean
  // A save was refused because the step changed in another window or by
  // another user since the editor loaded it; the banner offers to reload the
  // server's version (discarding the edits) or to save them over it.
  conflict: boolean
  onJump: () => void
  onSave: () => void
  onCancel: () => void
  onReloadConflict: () => void
  onOverwriteConflict: () => void
}

// The step editor's Save / Cancel, kept at the foot of the sidebar, outside
// its scrolling list, so they stay in reach however long the step's form
// grows or wherever the list is scrolled. Shown only while a step is open.
export default function TourEditSaveBar({
  stepName, dirty, saving, conflict, onJump, onSave, onCancel, onReloadConflict, onOverwriteConflict,
}: Props) {
  const { t } = useI18n()
  return (
    <div
      role="region"
      aria-label={t('adminTour.saveBar.label')}
      style={{
        borderTop: '1px solid var(--color-border)',
        padding: '8px 12px',
        background: 'var(--color-surface)',
        boxShadow: '0 -4px 12px rgba(15,23,42,0.06)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      {conflict && (
        <ConflictBanner
          message={t('adminTour.stepConflict')}
          reloadLabel={t('adminTour.conflictReload')}
          overwriteLabel={t('adminTour.conflictOverwrite')}
          onReload={onReloadConflict}
          onOverwrite={onOverwriteConflict}
          disabled={saving}
        />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={onJump}
          title={t('adminTour.saveBar.jump')}
          style={{
            background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
            font: 'inherit', fontWeight: 700, color: 'var(--color-brand-700, #047857)',
            minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%',
          }}
        >
          {t('adminTour.saveBar.editing', { step: stepName })}
        </button>
        {dirty && (
          <span style={{
            fontSize: 11, fontWeight: 700, color: '#9a3412', background: '#fff7ed',
            border: '1px solid #fed7aa', borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap',
          }}>
            {t('adminTour.saveBar.unsaved')}
          </span>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
          {t('adminTour.saveBar.shortcut')}
        </span>
        <button type="button" onClick={onCancel} disabled={saving}>{t('adminTour.cancel')}</button>
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          aria-busy={saving}
          style={dirty ? {
            background: 'var(--color-brand-600)',
            color: 'var(--color-on-brand, #fff)',
            borderColor: 'var(--color-brand-600)',
            fontWeight: 700,
          } : undefined}
        >
          {saving ? t('adminTour.saving') : t('adminTour.save')}
        </button>
      </div>
    </div>
  )
}
