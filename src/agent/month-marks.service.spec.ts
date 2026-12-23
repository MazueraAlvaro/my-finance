import { ConfigService } from '@nestjs/config';
import { MonthMarksService } from './month-marks.service';

const redis = { exists: jest.fn(), set: jest.fn(), disconnect: jest.fn() };
jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn(() => redis),
}));

describe('MonthMarksService', () => {
  const marks = new MonthMarksService({
    get: jest.fn(),
  } as never as ConfigService);

  it('keys the mark by user, month and expense, for 70 days', async () => {
    await marks.set(1, '2026-12-01', 30);

    expect(redis.set).toHaveBeenCalledWith(
      'written:v1:1:2026-12:30',
      '1',
      'EX',
      6048000,
    );
  });

  it('reads the mark under the same key', async () => {
    redis.exists.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    await expect(marks.has(1, '2026-12-01', 30)).resolves.toBe(true);
    await expect(marks.has(1, '2026-12-01', 31)).resolves.toBe(false);
    expect(redis.exists).toHaveBeenNthCalledWith(1, 'written:v1:1:2026-12:30');
  });
});
