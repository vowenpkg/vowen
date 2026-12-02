export interface ToneUsage {
  readonly cancelled: number
  readonly requests: number
}

export function addToneUsage(
  current: ToneUsage,
  options: { readonly cancelled?: boolean | undefined } = {},
): ToneUsage {
  const opts = { __proto__: null, ...options } as typeof options
  return {
    cancelled: current.cancelled + Number(opts.cancelled ?? false),
    requests: current.requests + 1,
  }
}
