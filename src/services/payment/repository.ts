import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { claimMessage, COMMON_SCHEMA_SQL, withTransaction } from '../../common/db';
import { createEvent, DomainEvent, OrderCreatedPayload, PaymentResultPayload } from '../../common/events';
import { addToOutbox } from '../../common/outbox';
import { decidePayment } from './domain';

export const PAYMENT_SCHEMA_SQL = `
  ${COMMON_SCHEMA_SQL}
  CREATE TABLE IF NOT EXISTS payments (
    id           UUID PRIMARY KEY,
    order_id     UUID        NOT NULL UNIQUE,
    amount_cents BIGINT      NOT NULL,
    currency     CHAR(3)     NOT NULL,
    status       TEXT        NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
    reason       TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;

export type ChargeResult = 'charged' | 'declined' | 'duplicate';

export class PaymentRepository {
  constructor(
    private readonly pool: Pool,
    private readonly limitCents?: number,
  ) {}

  async migrate(): Promise<void> {
    await this.pool.query(PAYMENT_SCHEMA_SQL);
  }

  /**
   * Handles order.created exactly once: the idempotency claim, the payment row
   * and the outgoing payment event all commit in ONE transaction. A redelivered
   * message hits the claim (or the UNIQUE order_id) and does nothing.
   */
  async chargeForOrder(event: DomainEvent<OrderCreatedPayload>): Promise<ChargeResult> {
    return withTransaction(this.pool, async (client) => {
      if (!(await claimMessage(client, event.id))) return 'duplicate';

      const order = event.payload;
      const decision = decidePayment(order, this.limitCents);
      const paymentId = randomUUID();
      const inserted = await client.query(
        `INSERT INTO payments (id, order_id, amount_cents, currency, status, reason)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (order_id) DO NOTHING`,
        [
          paymentId,
          order.orderId,
          order.amountCents,
          order.currency,
          decision.status,
          decision.status === 'FAILED' ? decision.reason : null,
        ],
      );
      if (inserted.rowCount === 0) return 'duplicate';

      const payload: PaymentResultPayload = {
        orderId: order.orderId,
        paymentId,
        amountCents: order.amountCents,
        currency: order.currency,
        ...(decision.status === 'FAILED' ? { reason: decision.reason } : {}),
      };
      const type = decision.status === 'SUCCEEDED' ? 'payment.succeeded' : 'payment.failed';
      await addToOutbox(client, createEvent(type, payload, event.correlationId));
      return decision.status === 'SUCCEEDED' ? 'charged' : 'declined';
    });
  }
}
