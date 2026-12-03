export interface RetryPolicy {
  /** Total delivery attempts, including the first one. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
};

/**
 * Exponential backoff: base, 2x base, 4x base ... capped at maxDelayMs.
 * `attempt` is the number of the attempt that just failed (1-based).
 */
export function backoffDelayMs(attempt: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY): number {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError('attempt must be a positive integer');
  const delay = policy.baseDelayMs * 2 ** (attempt - 1);
  return Math.min(delay, policy.maxDelayMs);
}

export type FailureDecision =
  | { action: 'retry'; nextAttempt: number; delayMs: number }
  | { action: 'dead-letter'; reason: string };

/** What to do with a message whose attempt number `attempt` just failed. */
export function decideOnFailure(
  attempt: number,
  error: unknown,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  isPermanent: (error: unknown) => boolean = () => false,
): FailureDecision {
  if (isPermanent(error)) {
    return { action: 'dead-letter', reason: `permanent error: ${errorMessage(error)}` };
  }
  if (attempt >= policy.maxAttempts) {
    return { action: 'dead-letter', reason: `gave up after ${attempt} attempts: ${errorMessage(error)}` };
  }
  return { action: 'retry', nextAttempt: attempt + 1, delayMs: backoffDelayMs(attempt, policy) };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
