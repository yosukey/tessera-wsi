// Nothing came back within the time withTimeout gave it.
export class TimedOutError extends Error {
  constructor() {
    super('timed-out')
    this.name = 'TimedOutError'
  }
}

// Run a request that must not be waited for forever (a form is locked until it
// is answered): after `ms` its signal is aborted and this rejects with a
// TimedOutError. A write given up on may still have reached the server.
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimedOutError())
      ctrl.abort()
    }, ms)
  })
  try {
    return await Promise.race([run(ctrl.signal), expired])
  } finally {
    clearTimeout(timer)
  }
}
