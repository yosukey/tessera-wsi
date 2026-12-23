import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { adminMe, isAbortError, isUnauthorizedError, type AdminMe } from '../lib/api'
import { logger } from '../lib/logger'

// The access check of a full-page admin view: `me` stays null until /me has
// confirmed the signed-in member may see the page, and the page renders its
// sections (which start loading at once) only then. Anyone `canView` refuses
// is sent to the dashboard, a session that is gone to the login screen; both
// replace this entry, so Back from there doesn't come back only to be
// redirected again. A transient failure (429 / 500 / network blip) must not
// evict a member holding a valid token: `failed` turns true and `retry` asks
// again.
export function useStaffPageAccess(canView: (me: AdminMe) => boolean): {
  me: AdminMe | null
  failed: boolean
  retry: () => void
} {
  const nav = useNavigate()
  const [me, setMe] = useState<AdminMe | null>(null)
  const [failed, setFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  // Read through a ref so the check runs once per mount (and per retry) even
  // when the caller passes a fresh inline function on every render.
  const canViewRef = useRef(canView)
  canViewRef.current = canView

  useEffect(() => {
    const ctrl = new AbortController()
    setFailed(false)
    adminMe({ signal: ctrl.signal })
      .then((m) => {
        if (canViewRef.current(m)) setMe(m)
        else nav('/admin/dashboard', { replace: true })
      })
      .catch((err) => {
        if (isAbortError(err)) return
        if (isUnauthorizedError(err)) { nav('/admin', { replace: true }); return }
        logger.error('adminMe failed:', err)
        setFailed(true)
      })
    return () => ctrl.abort()
    // `nav` only leaves the page; a new one must not repeat the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey])

  const retry = useCallback(() => setReloadKey((k) => k + 1), [])
  return { me, failed, retry }
}
