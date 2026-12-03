/**
 * Records which messages have already been handled, so a redelivered message
 * (RabbitMQ is at-least-once) does not trigger its side effect twice.
 */
export interface IdempotencyStore {
  /** Returns true if `key` was not seen before (and records it), false if it is a duplicate. */
  claim(key: string): Promise<boolean>;
  /** Forgets a claim, so the message can be processed again after a failed attempt. */
  release(key: string): Promise<void>;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly seen = new Set<string>();

  async claim(key: string): Promise<boolean> {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }

  async release(key: string): Promise<void> {
    this.seen.delete(key);
  }
}

/** Minimal slice of the ioredis client this store needs (keeps it easy to fake in tests). */
export interface RedisLike {
  set(key: string, value: string, mode: 'EX', seconds: number, flag: 'NX'): Promise<'OK' | null>;
  del(key: string): Promise<number>;
}

export class RedisIdempotencyStore implements IdempotencyStore {
  constructor(
    private readonly redis: RedisLike,
    private readonly namespace: string,
    private readonly ttlSeconds = 7 * 24 * 60 * 60,
  ) {}

  async claim(key: string): Promise<boolean> {
    const result = await this.redis.set(this.key(key), '1', 'EX', this.ttlSeconds, 'NX');
    return result === 'OK';
  }

  async release(key: string): Promise<void> {
    await this.redis.del(this.key(key));
  }

  private key(key: string): string {
    return `idempotency:${this.namespace}:${key}`;
  }
}

export type HandleResult = 'processed' | 'duplicate';

/**
 * Runs `handler` at most once per key. If the handler throws, the claim is
 * released so a retry can run it again, and the error is re-thrown.
 *
 * Use this for side effects that live outside your database (emails, SMS).
 * When the side effect is a database write, claim inside the same transaction
 * instead (see the payment service), so the claim and the write commit together.
 */
export async function handleOnce(store: IdempotencyStore, key: string, handler: () => Promise<void>): Promise<HandleResult> {
  const isNew = await store.claim(key);
  if (!isNew) return 'duplicate';
  try {
    await handler();
    return 'processed';
  } catch (error) {
    await store.release(key);
    throw error;
  }
}
