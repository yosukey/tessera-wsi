import { useCallback, useEffect, useRef } from 'react'

// The sentinel tokens this page load has pushed or taken over. An entry
// carrying any other token was pushed before the page was reloaded.
const knownTokens = new Set<string>()

// The mounted guards. A page can hold several (the dashboard's own, its open
// tab's, a dialog's); they share one sentinel entry, so Back asks once for
// all of them and never has to pass more than one.
type Guard = { dirty: boolean; message: string }
const guards = new Set<Guard>()
// Identifies the current sentinel in history.state, so that an unmount can
// tell it from a page the user navigated on to.
let token = ''
// Pathname the sentinel was pushed on, or null while no sentinel is in place.
let sentinelPath: string | null = null
// An in-app exit waiting for the step back off the sentinel to land.
let pendingExit: (() => void) | null = null

function onSentinel(): boolean {
  return sentinelPath !== null
    && window.location.pathname === sentinelPath
    && window.history.state?.wsiNavGuard === token
}

function pushSentinel() {
  token = `g${Math.random().toString(36).slice(2)}`
  knownTokens.add(token)
  sentinelPath = window.location.pathname
  window.history.pushState({ ...(window.history.state ?? {}), wsiNavGuard: token }, '')
}

function onPop() {
  const exit = pendingExit
  if (exit) {
    // Back on the page's own entry: carry out the in-app exit from here.
    pendingExit = null
    sentinelPath = null
    exit()
    return
  }
  if (sentinelPath === null) return
  if (window.location.pathname !== sentinelPath) {
    // Already somewhere else (multi-entry jump): nothing left to guard.
    sentinelPath = null
    return
  }
  const questions = new Set([...guards].filter((g) => g.dirty).map((g) => g.message))
  if (![...questions].every((q) => window.confirm(q))) {
    pushSentinel()
    return
  }
  sentinelPath = null
  window.history.back()
}

function register(guard: Guard) {
  if (guards.size === 0) window.addEventListener('popstate', onPop)
  guards.add(guard)
}

function unregister(guard: Guard) {
  guards.delete(guard)
  // A component that remounts on the same URL (a dashboard tab switched away
  // and back) would otherwise leave one sentinel per mount behind, each costing
  // the user an extra Back press. Take the sentinel off the stack when nothing
  // is at stake any more - but only while it is the current entry: after a
  // navigation elsewhere, popping would undo the user's navigation.
  const atStake = guard.dirty || [...guards].some((g) => g.dirty)
  if (!atStake && !pendingExit && onSentinel()) {
    sentinelPath = null
    window.history.back()
  }
  if (guards.size === 0) {
    window.removeEventListener('popstate', onPop)
    sentinelPath = null
    pendingExit = null
  }
}

/**
 * Confirm before browser Back / Forward discards unsaved edits.
 *
 * The app uses <BrowserRouter>, so react-router's useBlocker is unavailable.
 * Instead, the first time ``dirty`` turns true a sentinel history entry (same
 * URL) is pushed on top of the page's own. Back then lands on the page's own
 * entry — same URL, so the router has nothing to re-render — and the popstate
 * handler asks for confirmation:
 *
 *   - cancel:  the sentinel is pushed again, so the user is back where they were;
 *   - confirm: (or no longer dirty) one more history.back() leaves the page,
 *     so the sentinel never costs the user an extra Back press.
 *
 * In-app exits must go through the returned ``leave(go)``: navigating from
 * the sentinel would stack the next page on top of it, so Back from there
 * would land on the sentinel and then on the page's own entry (two presses to
 * get past one page), and a ``replace`` would overwrite only the sentinel,
 * keeping the page reachable by Back (a deleted tour reopening). ``leave``
 * steps back off the sentinel first and runs ``go`` from the page's own entry.
 * It does not ask: the caller confirms discarding edits itself.
 *
 * A reload keeps the sentinel in place (the page reloads on top of it); the
 * guard that mounts on it takes it over, so it still costs no extra Back press.
 *
 * Limits: a multi-entry jump (long-press Back menu) has already navigated by
 * the time popstate fires and is not intercepted; ``beforeunload`` covers
 * tab close / reload.
 */
export function useUnsavedNavigationGuard(dirty: boolean, message: string): (go: () => void) => void {
  const guard = useRef<Guard>({ dirty, message }).current
  useEffect(() => {
    guard.dirty = dirty
    guard.message = message
  }, [guard, dirty, message])

  useEffect(() => {
    register(guard)
    // Mounted on a sentinel an earlier load of the page pushed (the page was
    // reloaded with one in place): treat it as this load's own, or Back would
    // first land on the page's own entry - the same page - before leaving it.
    // A sentinel this page load pushed belongs to a guard that is unmounting
    // (and stepping off it) and is left alone.
    const inherited: unknown = window.history.state?.wsiNavGuard
    if (typeof inherited === 'string' && !knownTokens.has(inherited)) {
      knownTokens.add(inherited)
      token = inherited
      sentinelPath = window.location.pathname
    }
    return () => unregister(guard)
  }, [guard])

  useEffect(() => {
    if (dirty && sentinelPath === null) pushSentinel()
  }, [dirty])

  return useCallback((go: () => void) => {
    if (pendingExit) {
      // Called again before the step back has landed (a double click): the
      // later exit replaces the earlier one. A second history.back() would
      // step past the page's own entry as well.
      pendingExit = go
      return
    }
    if (!onSentinel()) {
      go()
      return
    }
    pendingExit = go
    window.history.back()
  }, [])
}
