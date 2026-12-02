export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    globalThis.setTimeout(resolve, ms > 0 ? ms : 0)
  })
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => {
    globalThis.setTimeout(resolve, 0)
  })
}
