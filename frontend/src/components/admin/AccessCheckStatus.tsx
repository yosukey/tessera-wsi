import React from 'react'
import { Button } from '../ui'
import { useI18n } from '../../lib/i18n'

// Shown in place of an admin page's content until useStaffPageAccess has let
// the member in: a loading line, or the failed check with its retry.
export default function AccessCheckStatus({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const { t } = useI18n()
  if (!failed) return <div style={{ fontSize: 'var(--font-size-sm)', opacity: 0.6 }}>{t('adminDash.loading')}</div>
  return (
    <div role="alert" style={{ fontSize: 'var(--font-size-sm)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
      <span style={{ color: 'var(--color-danger-fg)' }}>{t('adminDash.accessCheckFailed')}</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>{t('adminDash.retry')}</Button>
    </div>
  )
}
