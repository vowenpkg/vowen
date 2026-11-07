const sessionActionQueues = new Map<string, Promise<void>>()

export function browserSessionActionIsPending(sessionId: string): boolean {
  return sessionActionQueues.has(sessionId)
}

export function queueBrowserSessionAction<T>(
  sessionId: string,
  run: () => Promise<T>,
): Promise<T> {
  const previous = sessionActionQueues.get(sessionId) ?? Promise.resolve()
  const result = previous.then(run)
  const tail = result.then(
    () => undefined,
    () => undefined,
  )
  sessionActionQueues.set(sessionId, tail)
  void tail.finally(() => {
    if (sessionActionQueues.get(sessionId) === tail) {
      sessionActionQueues.delete(sessionId)
    }
  })
  return result
}

export function waitForBrowserSessionActions(
  sessionId: string,
  timeoutMs: number,
): Promise<boolean> {
  const active = sessionActionQueues.get(sessionId)
  if (!active) {
    return Promise.resolve(true)
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    void active.then(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}
