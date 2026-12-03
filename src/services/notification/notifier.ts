import { DomainEvent, PaymentResultPayload } from '../../common/events';
import { handleOnce, HandleResult, IdempotencyStore } from '../../common/idempotency';
import { Logger } from '../../common/logger';

export interface Notification {
  orderId: string;
  subject: string;
  body: string;
}

/** Where notifications go. Swap ConsoleChannel for an email or SMS provider in production. */
export interface NotificationChannel {
  send(notification: Notification): Promise<void>;
}

export function formatAmount(amountCents: number, currency: string): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amountCents / 100);
}

export function renderNotification(event: DomainEvent<PaymentResultPayload>): Notification {
  const { orderId, amountCents, currency, reason } = event.payload;
  const amount = formatAmount(amountCents, currency);
  if (event.type === 'payment.succeeded') {
    return {
      orderId,
      subject: 'Your order is confirmed',
      body: `Payment of ${amount} received. Order ${orderId} is confirmed.`,
    };
  }
  return {
    orderId,
    subject: 'Your order could not be completed',
    body: `Payment of ${amount} for order ${orderId} failed (${reason ?? 'unknown reason'}). You have not been charged.`,
  };
}

export class ConsoleChannel implements NotificationChannel {
  constructor(private readonly logger: Logger) {}

  async send(notification: Notification): Promise<void> {
    this.logger.info({ notification }, 'notification sent');
  }
}

/**
 * Fails a share of sends on purpose (set NOTIFY_FAILURE_RATE), so you can watch
 * the retry queue and dead-letter queue do their job.
 */
export class FlakyChannel implements NotificationChannel {
  constructor(
    private readonly inner: NotificationChannel,
    private readonly failureRate: number,
    private readonly random: () => number = Math.random,
  ) {}

  async send(notification: Notification): Promise<void> {
    if (this.random() < this.failureRate) throw new Error('simulated provider outage');
    await this.inner.send(notification);
  }
}

/** Sends each event's notification at most once, even if RabbitMQ redelivers it. */
export function notifyOnce(
  store: IdempotencyStore,
  channel: NotificationChannel,
  event: DomainEvent<PaymentResultPayload>,
): Promise<HandleResult> {
  return handleOnce(store, event.id, () => channel.send(renderNotification(event)));
}
