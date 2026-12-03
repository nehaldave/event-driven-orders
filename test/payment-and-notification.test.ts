import pino from 'pino';
import { createEvent, PaymentResultPayload } from '../src/common/events';
import { InMemoryIdempotencyStore } from '../src/common/idempotency';
import {
  ConsoleChannel,
  FlakyChannel,
  Notification,
  NotificationChannel,
  notifyOnce,
  renderNotification,
} from '../src/services/notification/notifier';
import { decidePayment } from '../src/services/payment/domain';

describe('decidePayment', () => {
  const order = { orderId: 'o1', customerId: 'c1', currency: 'INR' };

  it('approves amounts within the limit', () => {
    expect(decidePayment({ ...order, amountCents: 100_000 }, 500_000)).toEqual({ status: 'SUCCEEDED' });
  });

  it('declines amounts above the limit', () => {
    expect(decidePayment({ ...order, amountCents: 500_001 }, 500_000)).toEqual({
      status: 'FAILED',
      reason: 'AMOUNT_LIMIT_EXCEEDED',
    });
  });

  it('declines zero amounts', () => {
    expect(decidePayment({ ...order, amountCents: 0 })).toEqual({ status: 'FAILED', reason: 'INVALID_AMOUNT' });
  });
});

const succeeded = createEvent<PaymentResultPayload>('payment.succeeded', {
  orderId: 'order-1',
  paymentId: 'pay-1',
  amountCents: 600_000,
  currency: 'INR',
});

describe('renderNotification', () => {
  it('confirms successful payments with the formatted amount', () => {
    const n = renderNotification(succeeded);
    expect(n.subject).toBe('Your order is confirmed');
    expect(n.body).toContain('₹6,000.00');
  });

  it('explains failed payments', () => {
    const failed = createEvent<PaymentResultPayload>('payment.failed', {
      orderId: 'order-2',
      paymentId: 'pay-2',
      amountCents: 100,
      currency: 'INR',
      reason: 'AMOUNT_LIMIT_EXCEEDED',
    });
    expect(renderNotification(failed).body).toContain('AMOUNT_LIMIT_EXCEEDED');
  });
});

describe('notifyOnce', () => {
  class RecordingChannel implements NotificationChannel {
    readonly sent: Notification[] = [];
    async send(notification: Notification) {
      this.sent.push(notification);
    }
  }

  it('sends one notification even when the event is delivered twice', async () => {
    const store = new InMemoryIdempotencyStore();
    const channel = new RecordingChannel();

    await notifyOnce(store, channel, succeeded);
    await notifyOnce(store, channel, succeeded);

    expect(channel.sent).toHaveLength(1);
  });

  it('lets a retry send after a provider failure', async () => {
    const store = new InMemoryIdempotencyStore();
    const recording = new RecordingChannel();
    const rolls = [0.1, 0.9]; // first send fails, second succeeds
    const flaky = new FlakyChannel(recording, 0.5, () => rolls.shift() ?? 1);

    await expect(notifyOnce(store, flaky, succeeded)).rejects.toThrow('simulated provider outage');
    await expect(notifyOnce(store, flaky, succeeded)).resolves.toBe('processed');
    expect(recording.sent).toHaveLength(1);
  });

  it('ConsoleChannel logs the notification', async () => {
    const logger = pino({ level: 'silent' });
    const info = jest.spyOn(logger, 'info');
    await new ConsoleChannel(logger).send(renderNotification(succeeded));
    expect(info).toHaveBeenCalled();
  });
});
