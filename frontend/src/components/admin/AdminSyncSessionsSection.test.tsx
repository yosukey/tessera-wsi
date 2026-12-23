// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  adminListAllSyncSessions: vi.fn(),
  endSyncSession: vi.fn(),
}))
vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api')
  return { ...actual, ...api }
})

import { I18nProvider } from '../../lib/i18n'
import { RateLimitError, UnauthorizedError, type AdminSyncSessionInfo } from '../../lib/api'
import AdminSyncSessionsSection from './AdminSyncSessionsSection'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

const session = (id: string, slide: string): AdminSyncSessionInfo => ({
  session_id: id, slide_id: 1, slide_title: slide, slide_catalog_id: null, owner_user_id: 1,
  owner_username: 'admin', owner_role: 'admin', presenter_connected: true, follower_count: 0,
  created_at: Math.floor(Date.now() / 1000), grace_remaining: null,
})

describe('AdminSyncSessionsSection', () => {
  it('takes one End at a time, every row waiting for it', async () => {
    // Another row's End must not be ignored without a word while one is out.
    api.adminListAllSyncSessions.mockResolvedValue([session('s-1', 'Liver'), session('s-2', 'Kidney')])
    api.endSyncSession.mockReturnValue(new Promise(() => {}))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<I18nProvider><AdminSyncSessionsSection /></I18nProvider>)
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^End/ })).toHaveLength(2))
    const ends = screen.getAllByRole('button', { name: /^End/ }) as HTMLButtonElement[]
    fireEvent.click(ends[0])
    await waitFor(() => expect(ends.every((b) => b.disabled)).toBe(true))
    expect(api.endSyncSession).toHaveBeenCalledTimes(1)
  })

  it('stops refreshing on its own once access is refused, and starts again after a refresh that works', async () => {
    vi.useFakeTimers()
    try {
      api.adminListAllSyncSessions.mockRejectedValue(new UnauthorizedError(403))
      render(<I18nProvider><AdminSyncSessionsSection /></I18nProvider>)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(api.adminListAllSyncSessions).toHaveBeenCalledTimes(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(api.adminListAllSyncSessions).toHaveBeenCalledTimes(1)
      api.adminListAllSyncSessions.mockResolvedValue([session('s-1', 'Liver')])
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(screen.getByText('Liver')).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
      expect(api.adminListAllSyncSessions).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says why a session could not be ended', async () => {
    api.adminListAllSyncSessions.mockResolvedValue([session('s-1', 'Liver')])
    api.endSyncSession.mockRejectedValue(new RateLimitError())
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<I18nProvider><AdminSyncSessionsSection /></I18nProvider>)
    fireEvent.click(await screen.findByRole('button', { name: 'End' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Too many requests/i)
  })
})
