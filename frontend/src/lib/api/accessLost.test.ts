// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeFetch } from '../../test/fakeFetch'
import { adminMe, clearToken, getToken, setToken } from './auth'
import { adminPerfGetRun } from './perf'
import { _resetLoginRedirectForTests, UnauthorizedError } from './shared'
import { adminListAllSyncSessions } from './sync'

beforeEach(() => setToken('tok'))
afterEach(() => {
  clearToken()
  _resetLoginRedirectForTests()
  vi.unstubAllGlobals()
})

describe('a refused staff token', () => {
  it.each([
    ['adminMe', () => adminMe()],
    ['adminPerfGetRun', () => adminPerfGetRun(1)],
  ])('is forgotten when %s answers 401', async (_name, request) => {
    fakeFetch([{ status: 401, body: { detail: 'Invalid token' } }])
    await expect(request()).rejects.toBeInstanceOf(UnauthorizedError)
    expect(getToken()).toBeNull()
  })

  it('is forgotten when the live-session list answers 401 on an admin page', async () => {
    window.history.replaceState({}, '', '/admin/server')
    // The full-page redirect itself is not implemented in jsdom.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    fakeFetch([{ status: 401, body: { detail: 'Invalid token' } }])
    await expect(adminListAllSyncSessions()).rejects.toBeInstanceOf(UnauthorizedError)
    expect(getToken()).toBeNull()
    errors.mockRestore()
    window.history.replaceState({}, '', '/')
  })

  it('is kept on a 403: the login is good, only the role is not', async () => {
    fakeFetch([{ status: 403, body: { detail: 'Forbidden' } }, { status: 403, body: { detail: 'Forbidden' } }])
    await expect(adminMe()).rejects.toMatchObject({ status: 403 })
    await expect(adminListAllSyncSessions()).rejects.toMatchObject({ status: 403 })
    expect(getToken()).toBe('tok')
  })
})
