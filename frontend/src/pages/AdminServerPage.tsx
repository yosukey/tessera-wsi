import React from 'react'
import { Link, useNavigate } from 'react-router'
import { clearAdminSession } from '../lib/api'
import { Button } from '../components/ui'
import { canViewServer } from '../lib/admin/permissions'
import { useI18n } from '../lib/i18n'
import { useStaffPageAccess } from '../hooks/useStaffPageAccess'
import LanguageSwitcher from '../components/LanguageSwitcher'
import AccessCheckStatus from '../components/admin/AccessCheckStatus'
import AdminServerSection from '../components/admin/AdminServerSection'
import AdminSyncSessionsSection from '../components/admin/AdminSyncSessionsSection'

export default function AdminServerPage() {
  const nav = useNavigate()
  const { t } = useI18n()
  // The sections (server details, the live-session list and its force-end
  // buttons) render only once /me has confirmed this role may see the page.
  const access = useStaffPageAccess(canViewServer)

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
            {t('adminDash.tabServer')}
          </h2>
          <div style={{ flex: 1 }} />
          <Link to="/admin/performance" style={{ fontSize: 'var(--font-size-sm)' }}>
            {t('adminDash.tabPerformance')}
          </Link>
          <Link to="/admin/dashboard" style={{ fontSize: 'var(--font-size-sm)' }}>
            {t('admin.dashboard')}
          </Link>
          <LanguageSwitcher />
          <Button size="sm" variant="ghost" onClick={onLogout}>{t('admin.logout')}</Button>
        </div>
        {access.me ? (
          <>
            <AdminServerSection />
            <AdminSyncSessionsSection />
          </>
        ) : (
          <AccessCheckStatus failed={access.failed} onRetry={access.retry} />
        )}
      </div>
    </div>
  )
}
