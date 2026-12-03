import request from 'supertest';
import pino from 'pino';
import { DomainEvent } from '../src/common/events';
import { createApp } from '../src/services/order/app';
import { Order } from '../src/services/order/domain';
import { OrderRepository } from '../src/services/order/repository';

class InMemoryOrders implements OrderRepository {
  readonly orders = new Map<string, Order>();
  readonly outbox: DomainEvent[] = [];

  async createWithEvent(order: Order, event: DomainEvent): Promise<void> {
    this.orders.set(order.id, order);
    this.outbox.push(event);
  }

  async findById(id: string): Promise<Order | null> {
    return this.orders.get(id) ?? null;
  }
}

function setup() {
  const repo = new InMemoryOrders();
  const app = createApp({ orders: repo, logger: pino({ level: 'silent' }) });
  return { repo, app };
}

const validOrder = {
  customerId: 'customer-42',
  items: [
    { sku: 'KEYBOARD', quantity: 1, unitPriceCents: 450_000 },
    { sku: 'MOUSE', quantity: 2, unitPriceCents: 75_000 },
  ],
};

describe('POST /orders', () => {
  it('accepts a valid order and queues an order.created event in the outbox', async () => {
    const { app, repo } = setup();

    const res = await request(app).post('/orders').set('x-correlation-id', 'corr-123').send(validOrder);

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'PENDING', amountCents: 600_000, currency: 'INR' });
    expect(res.headers.location).toBe(`/orders/${res.body.id}`);
    expect(repo.outbox).toHaveLength(1);
    expect(repo.outbox[0]).toMatchObject({
      type: 'order.created',
      correlationId: 'corr-123',
      payload: { orderId: res.body.id, amountCents: 600_000 },
    });
  });

  it('returns 400 with details for an invalid order, and writes nothing', async () => {
    const { app, repo } = setup();

    const res = await request(app).post('/orders').send({ customerId: '', items: [] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('ValidationError');
    expect(repo.outbox).toHaveLength(0);
  });

  it('returns 400 for malformed JSON', async () => {
    const { app } = setup();
    const res = await request(app).post('/orders').set('content-type', 'application/json').send('{"broken"');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('InvalidJson');
  });
});

describe('GET /orders/:id', () => {
  it('returns an order that exists', async () => {
    const { app } = setup();
    const created = await request(app).post('/orders').send(validOrder);

    const res = await request(app).get(`/orders/${created.body.id}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(created.body.id);
  });

  it('returns 404 for an unknown id and 400 for a malformed one', async () => {
    const { app } = setup();
    expect((await request(app).get('/orders/7f1d3c3e-8d6a-4a49-9a51-2b6f8d6e1a10')).status).toBe(404);
    expect((await request(app).get('/orders/not-a-uuid')).status).toBe(400);
  });
});

describe('health endpoints', () => {
  it('reports liveness and readiness', async () => {
    const { app } = setup();
    expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
    expect((await request(app).get('/ready')).status).toBe(200);
  });
});
