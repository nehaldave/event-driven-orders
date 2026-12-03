import { createEvent, MalformedEventError, parseEvent } from '../src/common/events';

describe('createEvent', () => {
  it('builds an envelope with a unique id and the given correlation id', () => {
    const a = createEvent('order.created', { orderId: '1' }, 'corr-1');
    const b = createEvent('order.created', { orderId: '1' }, 'corr-1');
    expect(a.id).not.toEqual(b.id);
    expect(a).toMatchObject({ type: 'order.created', correlationId: 'corr-1', payload: { orderId: '1' } });
    expect(Number.isNaN(Date.parse(a.occurredAt))).toBe(false);
  });
});

describe('parseEvent', () => {
  it('round-trips a serialised event', () => {
    const event = createEvent('payment.failed', { orderId: '1', reason: 'X' });
    expect(parseEvent(Buffer.from(JSON.stringify(event)))).toEqual(event);
  });

  it('rejects messages without an envelope', () => {
    expect(() => parseEvent('{"hello":"world"}')).toThrow(MalformedEventError);
  });

  it('throws on invalid JSON', () => {
    expect(() => parseEvent('not json')).toThrow(SyntaxError);
  });
});
