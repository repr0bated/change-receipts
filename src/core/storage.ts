export type StoredPair = { key: string; value: unknown };

export type StoredPage = {
  results: StoredPair[];
  /** Opaque cursor for the next page, or undefined when the prefix is exhausted. */
  nextCursor?: string;
};

export type PageRequest = {
  limit: number;
  cursor?: string;
};

export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  /** Remove a key. Optional so older test doubles keep working; callers fall back to set({}). */
  delete?(key: string): Promise<void>;
  /**
   * Atomic create-if-absent (Forge KVS `keyPolicy: 'FAIL_IF_EXISTS'`). Resolves true when the
   * key was created, false when it already existed. Optional; used for the per-issue write lock.
   */
  setIfAbsent?(key: string, value: unknown, ttlSeconds?: number): Promise<boolean>;
  /** One page of keys that begin with `prefix`, in key order (Forge KVS `kvs.query` semantics). */
  queryPrefixPage(prefix: string, page: PageRequest): Promise<StoredPage>;
}

export function memoryStore(seed: Record<string, unknown> = {}): KeyValueStore & { queryCalls: number } {
  const map = new Map<string, unknown>(Object.entries(seed));
  const store = {
    queryCalls: 0,
    async get(key: string) {
      return map.get(key);
    },
    async set(key: string, value: unknown) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
    async setIfAbsent(key: string, value: unknown) {
      if (map.has(key)) {
        return false;
      }
      map.set(key, value);
      return true;
    },
    async queryPrefixPage(prefix: string, page: PageRequest): Promise<StoredPage> {
      store.queryCalls += 1;
      const keys = [...map.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = page.cursor ? keys.findIndex((key) => key > page.cursor!) : 0;
      if (start < 0) {
        return { results: [] };
      }
      const slice = keys.slice(start, start + Math.max(1, page.limit));
      const last = slice[slice.length - 1];
      const more = start + slice.length < keys.length;
      return {
        results: slice.map((key) => ({ key, value: map.get(key) })),
        nextCursor: more && last ? last : undefined,
      };
    },
  };
  return store;
}
