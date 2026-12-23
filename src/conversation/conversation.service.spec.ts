// The jest mock factory and the reach into the client are untyped.
/* eslint-disable @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';
import { ConversationService } from './conversation.service';

jest.mock('ioredis', () => jest.requireActual('ioredis-mock'));

describe('ConversationService daily alert marker', () => {
  const service = new ConversationService({ get: () => undefined } as any);
  const redis = (service as any).redis;

  beforeEach(() => redis.flushall());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const at = (date: Date) =>
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: date });

  it('reports no alert for a user who has not been alerted today', async () => {
    await expect(service.wasAlertedToday(7)).resolves.toBe(false);
  });

  it('reports an alert after marking it', async () => {
    at(new Date(2026, 11, 31, 23, 30));

    await service.markAlertedToday(7);

    await expect(service.wasAlertedToday(7)).resolves.toBe(true);
    await expect(service.wasAlertedToday(8)).resolves.toBe(false);
    // The local day, not the UTC one.
    expect(await redis.ttl('alert:7:2026-12-31')).toBe(48 * 3600);
  });

  it('keys the marker by day, so yesterday does not count', async () => {
    at(new Date(2026, 11, 21, 23, 30));
    await service.markAlertedToday(7);
    jest.setSystemTime(new Date(2026, 11, 22, 0, 30));

    await expect(service.wasAlertedToday(7)).resolves.toBe(false);
  });

  // Repeating the warning is worse than skipping the daily reminder, and the
  // purchase is already saved by the time either is called.
  it('holds the reminder back, and does not throw, when Redis fails', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(redis, 'exists').mockRejectedValue(new Error('down'));
    jest.spyOn(redis, 'set').mockRejectedValue(new Error('down'));

    await expect(service.wasAlertedToday(7)).resolves.toBe(true);
    await expect(service.markAlertedToday(7)).resolves.toBeUndefined();
  });
});

describe('ConversationService month plan marker', () => {
  const service = new ConversationService({ get: () => undefined } as any);
  const redis = (service as any).redis;
  const december = { year: 2026, month: 12 };

  beforeEach(() => redis.flushall());
  afterEach(() => jest.restoreAllMocks());

  it('keeps one mark per user and budget month, for longer than a month', async () => {
    await expect(service.wasPlanShortTold(7, december)).resolves.toBe(false);

    await service.markPlanShortTold(7, december);

    await expect(service.wasPlanShortTold(7, december)).resolves.toBe(true);
    await expect(service.wasPlanShortTold(8, december)).resolves.toBe(false);
    await expect(
      service.wasPlanShortTold(7, { year: 2027, month: 1 }),
    ).resolves.toBe(false);
    expect(await redis.ttl('plan-short:7:2026-12')).toBe(40 * 24 * 3600);
  });

  it('holds the notice back, and does not throw, when Redis fails', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(redis, 'exists').mockRejectedValue(new Error('down'));
    jest.spyOn(redis, 'set').mockRejectedValue(new Error('down'));

    await expect(service.wasPlanShortTold(7, december)).resolves.toBe(true);
    await expect(
      service.markPlanShortTold(7, december),
    ).resolves.toBeUndefined();
  });
});
