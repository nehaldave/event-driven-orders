import { handleOnce, InMemoryIdempotencyStore, RedisIdempotencyStore, RedisLike } from '../src/common/idempotency';

describe('handleOnce', () => {
  it('runs the handler once and reports later deliveries as duplicates', async () => {
    const store = new InMemoryIdempotencyStore();
    const handler = jest.fn().mockResolvedValue(undefined);

    expect(await handleOnce(store, 'event-1', handler)).toBe('processed');
    expect(await handleOnce(store, 'event-1', handler)).toBe('duplicate');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('releases the claim when the handler fails, so a retry can succeed', async () => {
    const store = new InMemoryIdempotencyStore();
    const handler = jest.fn().mockRejectedValueOnce(new Error('provider down')).mockResolvedValueOnce(undefined);

    await expect(handleOnce(store, 'event-1', handler)).rejects.toThrow('provider down');
    expect(await handleOnce(store, 'event-1', handler)).toBe('processed');
    expect(handler).toHaveBeenCalledTimes(2);
  });
});

describe('RedisIdempotencyStore', () => {
  function fakeRedis(): RedisLike & { keys: Map<string, string> } {
    const keys = new Map<string, string>();
    return {
      keys,
      async set(key, value) {
        if (keys.has(key)) return null;
        keys.set(key, value);
        return 'OK';
      },
      async del(key) {
        return keys.delete(key) ? 1 : 0;
      },
    };
  }

  it('uses SET NX under a namespaced key', async () => {
    const redis = fakeRedis();
    const store = new RedisIdempotencyStore(redis, 'notifications');

    expect(await store.claim('abc')).toBe(true);
    expect(await store.claim('abc')).toBe(false);
    expect([...redis.keys.keys()]).toEqual(['idempotency:notifications:abc']);

    await store.release('abc');
    expect(await store.claim('abc')).toBe(true);
  });
});
