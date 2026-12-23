// @vitest-environment jsdom
import React from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ adminMe: vi.fn() }))
vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api')
  return { ...actual, ...api }
})

import { I18nProvider } from '../../lib/i18n'
import { RateLimitError, UnauthorizedError } from '../../lib/api'
import { isAdmin } from '../../lib/admin/permissions'
import AdminSubPage from './AdminSubPage'

const mounted = vi.fn()
function Content() {
  React.useEffect(() => { mounted() }, [])
  return <div>CONTENT</div>
}

function mount() {
  return render(
    <MemoryRouter initialEntries={['/admin/logs']}>
      <I18nProvider>
        <Routes>
          <Route path="/admin/logs" element={<AdminSubPage title="Logs" canView={isAdmin}><Content /></AdminSubPage>} />
          <Route path="/admin/dashboard" element={<div>DASHBOARD</div>} />
          <Route path="/admin" element={<div>LOGIN-PAGE</div>} />
        </Routes>
      </I18nProvider>
    </MemoryRouter>,
  )
}
const me = (role: string) => ({ id: 1, username: 'u', role, role_permissions: {} })

afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('AdminSubPage access check', () => {
  it('mounts its content only once the role is known to reach the page', async () => {
    let answer: (v: unknown) => void = () => {}
    api.adminMe.mockReturnValue(new Promise((r) => { answer = r }))
    mount()
    expect(screen.queryByText('CONTENT')).toBeNull()
    await act(async () => answer(me('admin')))
    expect(await screen.findByText('CONTENT')).toBeTruthy()
  })

  it('sends any other role to the dashboard without mounting it', async () => {
    api.adminMe.mockResolvedValue(me('manager'))
    mount()
    expect(await screen.findByText('DASHBOARD')).toBeTruthy()
    expect(mounted).not.toHaveBeenCalled()
  })

  it('sends a lost session to the login screen', async () => {
    api.adminMe.mockRejectedValue(new UnauthorizedError(401))
    mount()
    expect(await screen.findByText('LOGIN-PAGE')).toBeTruthy()
    expect(mounted).not.toHaveBeenCalled()
  })

  it('offers a retry when the check itself fails', async () => {
    api.adminMe.mockRejectedValueOnce(new RateLimitError()).mockResolvedValue(me('admin'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('CONTENT')).toBeTruthy()
  })
})
