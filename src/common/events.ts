import { randomUUID } from 'node:crypto';

/** Topic exchange every service publishes domain events to. Routing key = event type. */
export const EVENTS_EXCHANGE = 'domain.events';

export type EventType = 'order.created' | 'payment.succeeded' | 'payment.failed';

/** Envelope shared by every event on the bus. */
export interface DomainEvent<T = unknown> {
  /** Unique per event. Consumers use it as the idempotency key. */
  id: string;
  type: EventType;
  occurredAt: string;
  /** Follows one business flow (one order) across all services and logs. */
  correlationId: string;
  payload: T;
}

export interface OrderCreatedPayload {
  orderId: string;
  customerId: string;
  amountCents: number;
  currency: string;
}

export interface PaymentResultPayload {
  orderId: string;
  paymentId: string;
  amountCents: number;
  currency: string;
  reason?: string;
}

export function createEvent<T>(type: EventType, payload: T, correlationId: string = randomUUID()): DomainEvent<T> {
  return {
    id: randomUUID(),
    type,
    occurredAt: new Date().toISOString(),
    correlationId,
    payload,
  };
}

/** Parses and minimally validates a raw message body. Throws on malformed input. */
export function parseEvent(raw: Buffer | string): DomainEvent {
  const data: unknown = JSON.parse(raw.toString());
  if (
    typeof data !== 'object' ||
    data === null ||
    typeof (data as DomainEvent).id !== 'string' ||
    typeof (data as DomainEvent).type !== 'string' ||
    typeof (data as DomainEvent).correlationId !== 'string' ||
    !('payload' in data)
  ) {
    throw new MalformedEventError('Message is not a valid DomainEvent envelope');
  }
  return data as DomainEvent;
}

/** A message that can never succeed. It goes straight to the dead-letter queue, with no retries. */
export class MalformedEventError extends Error {
  override readonly name = 'MalformedEventError';
}
