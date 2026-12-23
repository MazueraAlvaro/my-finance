import { of } from 'rxjs';
import { FinanceApiService } from './finance-api.service';

describe('FinanceApiService.redeemLinkToken', () => {
  it('posts the code to the redeem route with the service key and no user', async () => {
    const answer = { userId: 7, account: 'ana@example.com' };
    const http = { post: jest.fn(() => of({ data: answer })) };
    const config: Record<string, string> = {
      FINANCE_API_URL: 'http://api.test/api',
      SERVICE_API_KEY: 'key',
    };
    const api = new FinanceApiService(
      http as any,
      { get: (name: string) => config[name] } as any,
    );

    await expect(
      api.redeemLinkToken('TELEGRAM', '5', 'ABCDE-FGHJK'),
    ).resolves.toEqual(answer);
    // Exact: an x-user-id or an extra field would not match.
    expect(http.post.mock.calls).toEqual([
      [
        'http://api.test/api/transactions/channels/link-tokens/redeem',
        { channel: 'TELEGRAM', chatId: '5', code: 'ABCDE-FGHJK' },
        { headers: { 'x-service-key': 'key' } },
      ],
    ]);
  });
});
