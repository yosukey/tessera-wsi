import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TimedOutError, withTimeout } from './withTimeout'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('withTimeout', () => {
  it('passes an answer or a failure on, and leaves no timer behind', async () => {
    await expect(withTimeout(100, async () => 'answer')).resolves.toBe('answer')
    await expect(withTimeout(100, async () => { throw new Error('refused') })).rejects.toThrow('refused')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts and rejects once the time is up, even if the request ignores the abort', async () => {
    let signal!: AbortSignal
    const run = withTimeout(100, (s) => { signal = s; return new Promise(() => {}) })
    const failed = expect(run).rejects.toBeInstanceOf(TimedOutError)
    await vi.advanceTimersByTimeAsync(99)
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal.aborted).toBe(true)
    await failed
  })

  it('says the time was up, not that the request was aborted', async () => {
    const run = withTimeout(100, (s) => new Promise((_, reject) => {
      s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const failed = expect(run).rejects.toBeInstanceOf(TimedOutError)
    await vi.advanceTimersByTimeAsync(100)
    await failed
  })
})
