import type { KeyValueStore } from './storage';

/**
 * Per-issue write lock for the receipt trail.
 *
 * Receipts for an issue live in one KVS value (`receipts:ISSUE`), so `record-change` and
 * `decide-receipt` are read-modify-write. Two writers at once (a Rovo call and a panel click,
 * or two agent calls) could otherwise both read the same trail and the later write would
 * silently drop the other receipt or fork the hash chain.
 *
 * Forge KVS has an atomic create-if-absent (`keyPolicy: 'FAIL_IF_EXISTS'`) but no
 * compare-and-swap for plain keys. Per the Forge Storage team, an expired-but-unswept TTL key
 * still blocks FAIL_IF_EXISTS, so TTL is only a sweeping backstop here: the lock value carries
 * its own logical `expiresAt`, is released explicitly, and a lock whose lease has passed is
 * taken over (best effort, not strict mutual exclusion).
 */

export const LOCK_LEASE_MS = 15_000;
export const LOCK_TTL_SECONDS = 60;
/** Waits between attempts; total wait stays well inside a Forge invocation. */
export const LOCK_BACKOFF_MS = [50, 100, 200, 400, 800, 1200] as const;

export type LockValue = { holder: string; acquiredAt: number; expiresAt: number };

export type LockOutcome<T> =
  | { ok: true; value: T; locked: boolean; waitedMs: number; tookOver: boolean }
  | { ok: false; busy: true; waitedMs: number; heldUntil?: number };

export type LockOptions = {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  leaseMs?: number;
  backoffMs?: readonly number[];
  holder?: string;
  /** Called when the store cannot take the lock for a reason other than a conflict. */
  onDegraded?: (error: string) => void;
};

export function storageKeyForIssueLock(issueKey: string): string {
  return `lock:receipts:${issueKey}`;
}

function readLock(value: unknown): LockValue | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const candidate = value as Partial<LockValue>;
  if (typeof candidate.holder !== 'string' || typeof candidate.expiresAt !== 'number' || !Number.isFinite(candidate.expiresAt)) {
    return undefined;
  }
  return {
    holder: candidate.holder,
    acquiredAt: typeof candidate.acquiredAt === 'number' ? candidate.acquiredAt : 0,
    expiresAt: candidate.expiresAt,
  };
}

let holderCounter = 0;
function newHolder(at: number): string {
  holderCounter = (holderCounter + 1) % 1_000_000;
  return `h-${at.toString(36)}-${holderCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run `fn` while holding the issue's receipt lock. If the store has no `setIfAbsent`
 * (older test doubles) or the lock call fails for a non-conflict reason, `fn` runs unlocked
 * (the pre-2.9.0 behaviour) and `locked` is false. Returns `busy` without running `fn` when
 * another live holder keeps the lock for the whole backoff.
 */
export async function withIssueLock<T>(
  store: KeyValueStore,
  issueKey: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<LockOutcome<T>> {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? realSleep;
  const leaseMs = options.leaseMs ?? LOCK_LEASE_MS;
  const backoff = options.backoffMs ?? LOCK_BACKOFF_MS;
  const key = storageKeyForIssueLock(issueKey);

  if (!store.setIfAbsent) {
    return { ok: true, value: await fn(), locked: false, waitedMs: 0, tookOver: false };
  }

  const holder = options.holder ?? newHolder(now());
  let waitedMs = 0;
  let tookOver = false;
  let heldUntil: number | undefined;

  for (let attempt = 0; attempt <= backoff.length; attempt += 1) {
    const at = now();
    const mine: LockValue = { holder, acquiredAt: at, expiresAt: at + leaseMs };
    let acquired: boolean;
    try {
      acquired = await store.setIfAbsent(key, mine, LOCK_TTL_SECONDS);
    } catch (error) {
      options.onDegraded?.(error instanceof Error ? error.message : String(error));
      return { ok: true, value: await fn(), locked: false, waitedMs, tookOver: false };
    }

    if (acquired) {
      try {
        return { ok: true, value: await fn(), locked: true, waitedMs, tookOver };
      } finally {
        await releaseIssueLock(store, key, holder);
      }
    }

    const existing = readLock(await safeGet(store, key));
    if (!existing || existing.expiresAt <= now()) {
      // Corrupt or expired lease (a crashed holder, or a TTL key not yet swept): take it over.
      if (store.delete) {
        await safeDelete(store, key);
        tookOver = true;
        continue;
      }
    } else {
      heldUntil = existing.expiresAt;
    }

    const wait = backoff[attempt];
    if (wait === undefined) {
      break;
    }
    await sleep(wait);
    waitedMs += wait;
  }

  return { ok: false, busy: true, waitedMs, heldUntil };
}

async function safeGet(store: KeyValueStore, key: string): Promise<unknown> {
  try {
    return await store.get(key);
  } catch {
    return undefined;
  }
}

async function safeDelete(store: KeyValueStore, key: string): Promise<void> {
  try {
    await store.delete?.(key);
  } catch {
    // Best effort; the next attempt will see the conflict again.
  }
}

/** Delete the lock only if this holder still owns it (a taken-over lease is left alone). */
export async function releaseIssueLock(store: KeyValueStore, key: string, holder: string): Promise<void> {
  const current = readLock(await safeGet(store, key));
  if (current && current.holder !== holder) {
    return;
  }
  if (store.delete) {
    await safeDelete(store, key);
  } else {
    try {
      await store.set(key, {});
    } catch {
      // ignore
    }
  }
}

export function busyMessage(issueKey: string): string {
  return `Another receipt write on ${issueKey} was still in progress, so nothing was stored and no comment was posted. Try again in a few seconds.`;
}
