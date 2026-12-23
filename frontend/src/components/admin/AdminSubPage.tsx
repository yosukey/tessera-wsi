import React from 'react'
import { Link, useNavigate } from 'react-router'
import { clearAdminSession, type AdminMe } from '../../lib/api'
import { Button } from '../ui'
import { useI18n } from '../../lib/i18n'
import { useStaffPageAccess } from '../../hooks/useStaffPageAccess'
import LanguageSwitcher from '../LanguageSwitcher'
import AccessCheckStatus from './AccessCheckStatus'

// Shell of the full-page admin views opened from the dashboard (analytics,
// audit history, error logs): a sticky title bar with the way back, the
// language switcher and logout, plus the access check the page needs: its
// content mounts (and starts loading) only once that check has passed.
export default function AdminSubPage({
  title,
  canView,
  children,
}: {
  title: string
  // Whether the signed-in staff member may see this page; anyone else is sent
  // back to the dashboard.
  canView: (me: AdminMe) => boolean
  children: React.ReactNode
}) {
  const nav = useNavigate()
  const { t } = useI18n()
  const access = useStaffPageAccess(canView)

  function onLogout() {
    if (!window.confirm(t('admin.logoutConfirm'))) return
    clearAdminSession()
    nav('/admin')
  }

  return (
    <div style={{
      minHeight: 'var(--vp-height, 100vh)',
      background: 'var(--color-bg)',
      // Top spacing is owned by the sticky header below (via its paddingTop) so
      // it stays opaque and visible when pinned; the root keeps only the side
      // and bottom insets.
      padding: '0 var(--space-4) var(--space-5)',
    }}>
      <div style={{ maxWidth: 1400, margin: '0 auto' }}>
        {/* Keep the title and back/logout navigation pinned to the top of the
            viewport while scrolling the page content. The opaque background
            covers content scrolling underneath; the vertical padding (rather
            than a bottom margin) keeps that cover gap-free while pinned. */}
        <div style={{
          position: 'sticky',
          top: 0,
          zIndex: 1,
          background: 'var(--color-bg)',
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--space-3)',
          paddingTop: 'var(--space-5)',
          paddingBottom: 'var(--space-4)',
        }}>
          <h2 style={{
            margin: 0,
            fontSize: 'var(--font-size-2xl)',
            fontWeight: 700,
            letterSpacing: '-0.01em',
          }}>
            {title}
          </h2>
          <div style={{ flex: 1 }} />
          <Link to="/admin/dashboard" style={{ fontSize: 'var(--font-size-sm)' }}>
            {t('admin.dashboard')}
          </Link>
          <LanguageSwitcher />
          <Button size="sm" variant="ghost" onClick={onLogout}>{t('admin.logout')}</Button>
        </div>
        {access.me ? children : <AccessCheckStatus failed={access.failed} onRetry={access.retry} />}
      </div>
    </div>
  )
}
