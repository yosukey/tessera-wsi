// @vitest-environment jsdom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('qrcode', () => ({ default: { toCanvas: () => Promise.resolve() } }))

import { I18nProvider } from '../lib/i18n'
import type { AudienceFrame, FollowerInfo } from '../lib/sync'
import SyncPresenterSidebar from './SyncPresenterSidebar'

const session = {
  session_id: 's1',
  slide_id: 1,
  slide_public_id: 'p1',
  follower_url: 'https://wsi.example.org/slides/p1?sync=s1',
}

function follower(over: Partial<FollowerInfo>): FollowerInfo {
  return {
    id: 'f1', name: 'Hanako', ip: '203.0.113.7',
    ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/128.0 Safari/537.36',
    hostname: null, joined_at: Date.now() / 1000, visible: true, vw: null, vh: null,
    ...over,
  }
}

function show(audience: AudienceFrame) {
  return render(
    <I18nProvider>
      <SyncPresenterSidebar session={session} audience={audience} connState="open" onStop={vi.fn()} />
    </I18nProvider>,
  )
}

describe('SyncPresenterSidebar audience rows', () => {
  afterEach(cleanup)

  it('shows the address and browser of a follower', () => {
    show({ type: 'audience', count: 1, followers: [follower({})] })
    expect(screen.getByText('203.0.113.7 — Chrome 128 / Windows')).toBeTruthy()
    expect(screen.queryByText(/pseudonym/i)).toBeNull()
  })

  // Every iPhone / iPad UA says "like Mac OS X", and the other browsers there
  // carry their own token instead of Chrome/ or Firefox/.
  it.each([
    ['Safari 17.4 / iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'],
    ['Safari 17.4 / iOS', 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'],
    ['Chrome 128 / iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/128.0.6613.98 Mobile/15E148 Safari/604.1'],
    ['Firefox 129 / iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/129.0 Mobile/15E148 Safari/605.1.15'],
    ['Edge 128 / iOS', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/128.0.2739.60 Mobile/15E148 Safari/604.1'],
    ['Safari 17.4 / macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'],
    ['Edge 128 / Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0'],
    ['Edge 128 / Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36 EdgA/128.0.0.0'],
    ['Chrome 128 / Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36'],
  ])('names %s', (label, ua) => {
    show({ type: 'audience', count: 1, followers: [follower({ ua })] })
    expect(screen.getByText(`203.0.113.7 — ${label}`)).toBeTruthy()
  })

  // Analytics privacy mode "hashed": the server sends a pseudonym and no UA.
  it('explains a pseudonymous audience and drops the empty browser part', () => {
    show({
      type: 'audience', count: 1, pseudonymous: true,
      followers: [follower({ ip: '3fa9c2d1e0b4', ua: '', hostname: null })],
    })
    expect(screen.getByText('3fa9c2d1e0b4')).toBeTruthy()
    expect(screen.getByText(/pseudonyms/)).toBeTruthy()
  })
})
