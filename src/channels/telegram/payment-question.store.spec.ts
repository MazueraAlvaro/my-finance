// The jest mock factory and the reach into the client are untyped.
/* eslint-disable @typescript-eslint/no-unsafe-return */
import { PaymentQuestions } from './payment-question.store';

// An in-memory Redis that runs the Lua script itself.
jest.mock('ioredis', () => jest.requireActual('ioredis-mock'));

describe('PaymentQuestions', () => {
  const questions = new PaymentQuestions({ get: () => undefined } as any);
  const redis = (questions as any).redis;

  beforeEach(() => redis.flushall());

  it('keeps one question per chat, as long as the history lasts', async () => {
    await questions.open('5', 101);
    await questions.open('5', 102);

    expect(await redis.ttl('telegram:question:v1:5')).toBe(3600);
    await expect(questions.claim('5', 101)).resolves.toBe(false);
    await expect(questions.claim('5', 102)).resolves.toBe(true);
  });

  it('gives a question to exactly one of two concurrent taps', async () => {
    await questions.open('5', 101);

    const claims = await Promise.all([
      questions.claim('5', 101),
      questions.claim('5', 101),
    ]);

    expect(claims.sort()).toEqual([false, true]);
    await expect(questions.claim('5', 101)).resolves.toBe(false);
  });

  it('retires whatever question is open', async () => {
    await questions.open('5', 101);
    await questions.close('5');

    await expect(questions.claim('5', 101)).resolves.toBe(false);
  });
});
