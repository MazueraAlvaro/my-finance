/* eslint-disable @typescript-eslint/require-await */
import { PaymentQuestions } from './payment-question.store';

const redis = {
  set: jest.fn(async () => 'OK'),
  del: jest.fn(async () => 1),
  eval: jest.fn(async () => 1),
  disconnect: jest.fn(),
};
jest.mock('ioredis', () => jest.fn(() => redis));

describe('PaymentQuestions', () => {
  const questions = new PaymentQuestions({ get: () => undefined } as any);
  const KEY = 'telegram:question:v1:5';

  it('keeps one question per chat, as long as the history lasts', async () => {
    await questions.open('5', 101);
    expect(redis.set).toHaveBeenCalledWith(KEY, '101', 'EX', 3600);
  });

  it('claims a question by comparing and deleting in one step', async () => {
    await expect(questions.claim('5', 101)).resolves.toBe(true);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringMatching(/get.*ARGV\[1\][\s\S]*del/),
      1,
      KEY,
      '101',
    );
    redis.eval.mockResolvedValueOnce(0);
    await expect(questions.claim('5', 101)).resolves.toBe(false);
  });

  it('retires whatever question is open', async () => {
    await questions.close('5');
    expect(redis.del).toHaveBeenCalledWith(KEY);
  });
});
