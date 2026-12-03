import { intEnv, requireEnv } from '../../common/config';
import { createPool } from '../../common/db';
import { DomainEvent, OrderCreatedPayload } from '../../common/events';
import { createLogger } from '../../common/logger';
import { OutboxRelay } from '../../common/outbox';
import { connectBroker, consume, publishEvent, setupQueue } from '../../common/rabbit';
import { DEFAULT_LIMIT_CENTS } from './domain';
import { PaymentRepository } from './repository';

async function main(): Promise<void> {
  const logger = createLogger('payment-service');
  const pool = createPool(requireEnv('DATABASE_URL'));
  const payments = new PaymentRepository(pool, intEnv('PAYMENT_LIMIT_CENTS', DEFAULT_LIMIT_CENTS));
  await payments.migrate();

  const broker = await connectBroker(requireEnv('RABBITMQ_URL'), logger);
  const relay = new OutboxRelay(pool, (event) => publishEvent(broker.channel, event), logger);
  relay.start();

  const queues = await setupQueue(broker.channel, 'payment-service.orders', ['order.created']);
  await consume(
    broker.channel,
    queues,
    async (event: DomainEvent) => {
      const result = await payments.chargeForOrder(event as DomainEvent<OrderCreatedPayload>);
      logger.info({ eventId: event.id, correlationId: event.correlationId, result }, 'order.created handled');
    },
    logger,
  );
  logger.info('payment-service consuming order.created');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    relay.stop();
    await broker.close().catch(() => undefined);
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('payment-service failed to start', error);
  process.exit(1);
});
