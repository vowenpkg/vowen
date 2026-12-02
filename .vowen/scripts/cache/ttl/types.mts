export interface ClearOptions {
  memoOnly?: boolean | undefined
}
export interface TtlCacheEntry<T> {
  data: T
  expiresAt: number
}
export interface TtlCacheOptions {
  ttl?: number | undefined
  memoize?: boolean | undefined
  memoMaxSize?: number | undefined
  prefix?: string | undefined
}
export interface TtlCache {
  get<T>(key: string): Promise<T | undefined>
  getAll<T>(pattern: string): Promise<Map<string, T>>
  getOrFetch<T>(key: string, fetcher: () => Promise<T>): Promise<T>
  set<T>(key: string, data: T): Promise<void>
  delete(key: string): Promise<void>
  deleteAll(pattern?: string | undefined): Promise<number>
  clear(options?: ClearOptions | undefined): Promise<void>
}
