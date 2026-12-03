import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export type OrderStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED';

export interface OrderItem {
  sku: string;
  quantity: number;
  unitPriceCents: number;
}

export interface Order {
  id: string;
  customerId: string;
  items: OrderItem[];
  amountCents: number;
  currency: string;
  status: OrderStatus;
  cancellationReason?: string;
  createdAt: string;
  updatedAt: string;
}

export const createOrderSchema = z.object({
  customerId: z.string().trim().min(1, 'customerId is required'),
  currency: z
    .string()
    .length(3, 'currency must be a 3-letter ISO code')
    .transform((value) => value.toUpperCase())
    .default('INR'),
  items: z
    .array(
      z.object({
        sku: z.string().trim().min(1),
        quantity: z.number().int().positive().max(1_000),
        unitPriceCents: z.number().int().nonnegative(),
      }),
    )
    .min(1, 'an order needs at least one item')
    .max(100),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export function totalCents(items: OrderItem[]): number {
  return items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);
}

export function newOrder(input: CreateOrderInput, now: Date = new Date()): Order {
  const timestamp = now.toISOString();
  return {
    id: randomUUID(),
    customerId: input.customerId,
    items: input.items,
    amountCents: totalCents(input.items),
    currency: input.currency,
    status: 'PENDING',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export type PaymentOutcome = 'payment.succeeded' | 'payment.failed';

/**
 * Order state machine. Only a PENDING order reacts to a payment result;
 * anything else (a duplicate or late event) leaves the order unchanged, so
 * replaying events is always safe.
 */
export function applyPaymentOutcome(current: OrderStatus, outcome: PaymentOutcome): OrderStatus {
  if (current !== 'PENDING') return current;
  return outcome === 'payment.succeeded' ? 'CONFIRMED' : 'CANCELLED';
}
