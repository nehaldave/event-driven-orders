import { intEnv, requireEnv } from '../../common/config';
import { createPool } from '../../common/db';
import { DomainEvent, PaymentResultPayload } from '../../common/events';
import { createLogger } from '../../common/logger';
import { OutboxRelay } from '../../common/outbox';
import { connectBroker, consume, publishEvent, setupQueue } from '../../common/rabbit';
import { createApp } from './app';
import { PgOrderRepository } from './repository';

async function main(): Promise<void> {
  const logger = createLogger('order-service');
  const pool = createPool(requireEnv('DATABASE_URL'));
  const orders = new PgOrderRepository(pool);
  await orders.migrate();

  const broker = await connectBroker(requireEnv('RABBITMQ_URL'), logger);
  const relay = new OutboxRelay(pool, (event) => publishEvent(broker.channel, event), logger);
  relay.start();

  const queues = await setupQueue(broker.channel, 'order-service.payment-results', [
    'payment.succeeded',
    'payment.failed',
  ]);
  await consume(
    broker.channel,
    queues,
    async (event: DomainEvent) => {
      const result = await orders.applyPaymentResult(event as DomainEvent<PaymentResultPayload>);
      logger.info(
        { eventId: event.id, type: event.type, correlationId: event.correlationId, result },
        'payment result applied',
      );
    },
    logger,
  );

  const app = createApp({
    orders,
    logger,
    isReady: async () => {
      await pool.query('SELECT 1');
      return true;
    },
  });
  const port = intEnv('PORT', 3000);
  const server = app.listen(port, () => logger.info({ port }, 'order-service listening'));

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    relay.stop();
    server.close();
    await broker.close().catch(() => undefined);
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('order-service failed to start', error);
  process.exit(1);
});
