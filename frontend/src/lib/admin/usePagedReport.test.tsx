// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePagedReport, type PageQuery, type PagedReportResponse } from './usePagedReport'

afterEach(cleanup)

const page = (items: number[], snapshot = 100): PagedReportResponse<number> =>
  ({ total: 30, snapshot_id: snapshot, newer: 0, server_tz: {} as never, items })

type Fetch = (q: PageQuery, signal: AbortSignal) => Promise<PagedReportResponse<number>>
const mount = (fetchPage: Fetch) => renderHook(
  ({ filters }) => usePagedReport<number, PagedReportResponse<number>>(fetchPage, filters, () => 'failed', 10),
  { initialProps: { filters: 'a' } },
)

describe('usePagedReport when a load fails', () => {
  it('keeps the page on screen, its number and its snapshot, and a second try asks again', async () => {
    const fetchPage = vi.fn<Fetch>()
      .mockResolvedValueOnce(page([1, 2]))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(page([3, 4]))
    const { result } = mount(fetchPage)
    await waitFor(() => expect(result.current.items).toEqual([1, 2]))
    act(() => result.current.setOffset(10))
    await waitFor(() => expect(result.current.error).toBe('failed'))
    expect(result.current.offset).toBe(0)
    expect(result.current.items).toEqual([1, 2])
    act(() => result.current.setOffset(10))
    await waitFor(() => expect(result.current.items).toEqual([3, 4]))
    expect(result.current.offset).toBe(10)
    expect(result.current.error).toBe('')
    expect(fetchPage.mock.calls[2][0]).toEqual({ limit: 10, offset: 10, max_id: 100 })
  })

  it('goes on paging the snapshot on screen after a failed reload', async () => {
    const fetchPage = vi.fn<Fetch>()
      .mockResolvedValueOnce(page([1, 2]))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(page([3, 4]))
    const { result } = mount(fetchPage)
    await waitFor(() => expect(result.current.items).toEqual([1, 2]))
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.error).toBe('failed'))
    expect(result.current.snapshotId).toBe(100)
    act(() => result.current.setOffset(10))
    await waitFor(() => expect(result.current.items).toEqual([3, 4]))
    expect(fetchPage.mock.calls[2][0].max_id).toBe(100)
  })

  it('shows no rows of the old filters, nor their snapshot, when the new ones fail', async () => {
    const fetchPage = vi.fn<Fetch>()
      .mockResolvedValueOnce(page([1, 2]))
      .mockRejectedValueOnce(new Error('down'))
    const { result, rerender } = mount(fetchPage)
    await waitFor(() => expect(result.current.items).toEqual([1, 2]))
    rerender({ filters: 'b' })
    await waitFor(() => expect(result.current.error).toBe('failed'))
    expect(result.current.items).toEqual([])
    expect(result.current.snapshotId).toBeNull()
  })
})
