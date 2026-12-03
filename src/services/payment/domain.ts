import { OrderCreatedPayload } from '../../common/events';

/**
 * Stand-in for a real payment gateway, kept deterministic so the demo and the
 * tests are predictable: orders above the limit are declined.
 */
export const DEFAULT_LIMIT_CENTS = 5_000_000; // 50,000.00 in the order's currency

export type PaymentDecision =
  | { status: 'SUCCEEDED' }
  | { status: 'FAILED'; reason: string };

export function decidePayment(order: OrderCreatedPayload, limitCents: number = DEFAULT_LIMIT_CENTS): PaymentDecision {
  if (order.amountCents <= 0) return { status: 'FAILED', reason: 'INVALID_AMOUNT' };
  if (order.amountCents > limitCents) return { status: 'FAILED', reason: 'AMOUNT_LIMIT_EXCEEDED' };
  return { status: 'SUCCEEDED' };
}
