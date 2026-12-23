import { ConfigService } from '@nestjs/config';
import { MonthMarksService } from './month-marks.service';

const redis = { get: jest.fn(), set: jest.fn(), disconnect: jest.fn() };
jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn(() => redis),
}));

describe('MonthMarksService', () => {
  const marks = new MonthMarksService({
    get: jest.fn(),
  } as never as ConfigService);

  it('keys the mark by user, month and expense, for 70 days', async () => {
    await marks.set(1, '2026-12-01', 30, 600000);

    expect(redis.set).toHaveBeenCalledWith(
      'written:v1:1:2026-12:30',
      '600000',
      'EX',
      6048000,
    );
  });

  it('reads the mark under the same key', async () => {
    redis.get
      .mockResolvedValueOnce('done')
      .mockResolvedValueOnce('600000')
      .mockResolvedValueOnce(null);

    await expect(marks.get(1, '2026-12-01', 30)).resolves.toBe('done');
    await expect(marks.get(1, '2026-12-01', 30)).resolves.toBe(600000);
    await expect(marks.get(1, '2026-12-01', 31)).resolves.toBeNull();
    expect(redis.get).toHaveBeenNthCalledWith(1, 'written:v1:1:2026-12:30');
  });
});
