import { applyPaymentOutcome, createOrderSchema, newOrder, totalCents } from '../src/services/order/domain';

describe('order totals', () => {
  it('sums quantity x unit price', () => {
    expect(
      totalCents([
        { sku: 'A', quantity: 2, unitPriceCents: 1_500 },
        { sku: 'B', quantity: 1, unitPriceCents: 999 },
      ]),
    ).toBe(3_999);
  });
});

describe('createOrderSchema', () => {
  it('defaults the currency to INR and upper-cases it', () => {
    const withDefault = createOrderSchema.parse({ customerId: 'c1', items: [{ sku: 'A', quantity: 1, unitPriceCents: 1 }] });
    const lower = createOrderSchema.parse({
      customerId: 'c1',
      currency: 'eur',
      items: [{ sku: 'A', quantity: 1, unitPriceCents: 1 }],
    });
    expect(withDefault.currency).toBe('INR');
    expect(lower.currency).toBe('EUR');
  });

  it.each([
    ['no items', { customerId: 'c1', items: [] }],
    ['zero quantity', { customerId: 'c1', items: [{ sku: 'A', quantity: 0, unitPriceCents: 1 }] }],
    ['negative price', { customerId: 'c1', items: [{ sku: 'A', quantity: 1, unitPriceCents: -1 }] }],
    ['missing customer', { items: [{ sku: 'A', quantity: 1, unitPriceCents: 1 }] }],
  ])('rejects an order with %s', (_label, body) => {
    expect(createOrderSchema.safeParse(body).success).toBe(false);
  });
});

describe('newOrder', () => {
  it('starts PENDING with the computed total', () => {
    const order = newOrder(
      { customerId: 'c1', currency: 'INR', items: [{ sku: 'A', quantity: 3, unitPriceCents: 100 }] },
      new Date('2026-01-01T00:00:00Z'),
    );
    expect(order).toMatchObject({ status: 'PENDING', amountCents: 300, createdAt: '2026-01-01T00:00:00.000Z' });
  });
});

describe('applyPaymentOutcome (state machine)', () => {
  it('confirms or cancels a pending order', () => {
    expect(applyPaymentOutcome('PENDING', 'payment.succeeded')).toBe('CONFIRMED');
    expect(applyPaymentOutcome('PENDING', 'payment.failed')).toBe('CANCELLED');
  });

  it('ignores late or duplicate events once the order is final', () => {
    expect(applyPaymentOutcome('CONFIRMED', 'payment.failed')).toBe('CONFIRMED');
    expect(applyPaymentOutcome('CANCELLED', 'payment.succeeded')).toBe('CANCELLED');
  });
});
