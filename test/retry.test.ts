import { backoffDelayMs, decideOnFailure, RetryPolicy } from '../src/common/retry';

const policy: RetryPolicy = { maxAttempts: 4, baseDelayMs: 1_000, maxDelayMs: 5_000 };

describe('backoffDelayMs', () => {
  it('doubles the delay on every attempt', () => {
    expect([1, 2, 3].map((attempt) => backoffDelayMs(attempt, policy))).toEqual([1_000, 2_000, 4_000]);
  });

  it('never exceeds the maximum delay', () => {
    expect(backoffDelayMs(10, policy)).toBe(5_000);
  });

  it('rejects attempts below 1', () => {
    expect(() => backoffDelayMs(0, policy)).toThrow(RangeError);
  });
});

describe('decideOnFailure', () => {
  it('schedules a retry while attempts remain', () => {
    expect(decideOnFailure(1, new Error('db down'), policy)).toEqual({
      action: 'retry',
      nextAttempt: 2,
      delayMs: 1_000,
    });
  });

  it('dead-letters once the last attempt fails', () => {
    const decision = decideOnFailure(4, new Error('db down'), policy);
    expect(decision).toEqual({ action: 'dead-letter', reason: 'gave up after 4 attempts: db down' });
  });

  it('dead-letters permanent errors immediately', () => {
    const decision = decideOnFailure(1, new Error('bad payload'), policy, () => true);
    expect(decision.action).toBe('dead-letter');
  });
});
