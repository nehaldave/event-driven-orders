import { Pool } from 'pg';
import { claimMessage, COMMON_SCHEMA_SQL, withTransaction } from '../../common/db';
import { DomainEvent, PaymentResultPayload } from '../../common/events';
import { addToOutbox } from '../../common/outbox';
import { applyPaymentOutcome, Order, OrderStatus, PaymentOutcome } from './domain';

export interface OrderRepository {
  /** Saves the order and its order.created event atomically. */
  createWithEvent(order: Order, event: DomainEvent): Promise<void>;
  findById(id: string): Promise<Order | null>;
}

export const ORDER_SCHEMA_SQL = `
  ${COMMON_SCHEMA_SQL}
  CREATE TABLE IF NOT EXISTS orders (
    id                  UUID PRIMARY KEY,
    customer_id         TEXT        NOT NULL,
    items               JSONB       NOT NULL,
    amount_cents        BIGINT      NOT NULL CHECK (amount_cents >= 0),
    currency            CHAR(3)     NOT NULL,
    status              TEXT        NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED')),
    cancellation_reason TEXT,
    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL
  );
`;

interface OrderRow {
  id: string;
  customer_id: string;
  items: Order['items'];
  amount_cents: string;
  currency: string;
  status: OrderStatus;
  cancellation_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

function toOrder(row: OrderRow): Order {
  return {
    id: row.id,
    customerId: row.customer_id,
    items: row.items,
    amountCents: Number(row.amount_cents),
    currency: row.currency,
    status: row.status,
    ...(row.cancellation_reason ? { cancellationReason: row.cancellation_reason } : {}),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export type ApplyResult = 'updated' | 'unchanged' | 'duplicate' | 'unknown-order';

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(ORDER_SCHEMA_SQL);
  }

  async createWithEvent(order: Order, event: DomainEvent): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO orders (id, customer_id, items, amount_cents, currency, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          order.id,
          order.customerId,
          JSON.stringify(order.items),
          order.amountCents,
          order.currency,
          order.status,
          order.createdAt,
          order.updatedAt,
        ],
      );
      await addToOutbox(client, event);
    });
  }

  async findById(id: string): Promise<Order | null> {
    const { rows } = await this.pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    return rows[0] ? toOrder(rows[0]) : null;
  }

  /** Applies a payment result exactly once per event id, in one transaction. */
  async applyPaymentResult(event: DomainEvent<PaymentResultPayload>): Promise<ApplyResult> {
    return withTransaction(this.pool, async (client) => {
      if (!(await claimMessage(client, event.id))) return 'duplicate';

      const { rows } = await client.query<{ status: OrderStatus }>(
        'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
        [event.payload.orderId],
      );
      const current = rows[0]?.status;
      if (!current) return 'unknown-order';

      const next = applyPaymentOutcome(current, event.type as PaymentOutcome);
      if (next === current) return 'unchanged';

      await client.query(
        'UPDATE orders SET status = $2, cancellation_reason = $3, updated_at = now() WHERE id = $1',
        [event.payload.orderId, next, next === 'CANCELLED' ? (event.payload.reason ?? 'payment failed') : null],
      );
      return 'updated';
    });
  }
}
