import { randomUUID } from 'node:crypto';
import express, { NextFunction, Request, Response } from 'express';
import { createEvent, OrderCreatedPayload } from '../../common/events';
import { Logger } from '../../common/logger';
import { createOrderSchema, newOrder } from './domain';
import { OrderRepository } from './repository';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AppDeps {
  orders: OrderRepository;
  logger: Logger;
  /** Readiness check for dependencies (database, broker). */
  isReady?: () => Promise<boolean>;
}

export function createApp({ orders, logger, isReady = async () => true }: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/ready', async (_req, res) => {
    const ready = await isReady().catch(() => false);
    res.status(ready ? 200 : 503).json({ ready });
  });

  app.post('/orders', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'ValidationError', details: parsed.error.issues });
        return;
      }
      const correlationId = req.header('x-correlation-id') ?? randomUUID();
      const order = newOrder(parsed.data);
      const event = createEvent<OrderCreatedPayload>(
        'order.created',
        { orderId: order.id, customerId: order.customerId, amountCents: order.amountCents, currency: order.currency },
        correlationId,
      );

      await orders.createWithEvent(order, event);
      logger.info({ orderId: order.id, correlationId, amountCents: order.amountCents }, 'order created');

      res.status(202).location(`/orders/${order.id}`).setHeader('x-correlation-id', correlationId).json(order);
    } catch (error) {
      next(error);
    }
  });

  app.get('/orders/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = req.params.id ?? '';
      if (!UUID_PATTERN.test(id)) {
        res.status(400).json({ error: 'InvalidId' });
        return;
      }
      const order = await orders.findById(id);
      if (!order) {
        res.status(404).json({ error: 'NotFound' });
        return;
      }
      res.json(order);
    } catch (error) {
      next(error);
    }
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof SyntaxError) {
      res.status(400).json({ error: 'InvalidJson' });
      return;
    }
    logger.error({ err: error }, 'unhandled request error');
    res.status(500).json({ error: 'InternalError' });
  });

  return app;
}
