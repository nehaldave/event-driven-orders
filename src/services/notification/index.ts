import Redis from 'ioredis';
import { requireEnv } from '../../common/config';
import { DomainEvent, PaymentResultPayload } from '../../common/events';
import { RedisIdempotencyStore } from '../../common/idempotency';
import { createLogger } from '../../common/logger';
import { connectBroker, consume, setupQueue } from '../../common/rabbit';
import { ConsoleChannel, FlakyChannel, NotificationChannel, notifyOnce } from './notifier';

async function main(): Promise<void> {
  const logger = createLogger('notification-service');
  const redis = new Redis(requireEnv('REDIS_URL'), { maxRetriesPerRequest: 3 });
  const store = new RedisIdempotencyStore(redis, 'notification-service');

  const failureRate = Number(process.env.NOTIFY_FAILURE_RATE ?? 0);
  let channel: NotificationChannel = new ConsoleChannel(logger);
  if (failureRate > 0) {
    logger.warn({ failureRate }, 'simulating notification provider failures');
    channel = new FlakyChannel(channel, failureRate);
  }

  const broker = await connectBroker(requireEnv('RABBITMQ_URL'), logger);
  const queues = await setupQueue(broker.channel, 'notification-service.payment-results', [
    'payment.succeeded',
    'payment.failed',
  ]);
  await consume(
    broker.channel,
    queues,
    async (event: DomainEvent) => {
      const result = await notifyOnce(store, channel, event as DomainEvent<PaymentResultPayload>);
      logger.info({ eventId: event.id, correlationId: event.correlationId, result }, 'payment result handled');
    },
    logger,
  );
  logger.info('notification-service consuming payment results');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    await broker.close().catch(() => undefined);
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('notification-service failed to start', error);
  process.exit(1);
});
