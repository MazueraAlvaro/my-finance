import { HttpService } from '@nestjs/axios';
import axios from 'axios';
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

describe('FinanceApiService.getCreditCards', () => {
  // The URL axios would request, however the client builds it.
  async function requested(includeArchived?: boolean) {
    const urls: string[] = [];
    const http = axios.create({
      adapter: async (config) => {
        urls.push(axios.getUri(config));
        return Promise.resolve({
          data: [],
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        });
      },
    });
    const api = new FinanceApiService(new HttpService(http), {
      get: (name: string) =>
        name === 'FINANCE_API_URL' ? 'http://api.test/api' : 'key',
    } as any);

    await api.getCreditCards(7, includeArchived);
    return urls;
  }

  const cards = 'http://api.test/api/transactions/credit-cards';

  // The API compares the text: anything but `true` means false, and the budget
  // report would silently leave out what hidden cards owe.
  it('asks for hidden cards with exactly includeArchived=true', async () => {
    await expect(requested(true)).resolves.toEqual([
      `${cards}?includeArchived=true`,
    ]);
  });

  it.each([false, undefined])(
    'leaves the parameter out when includeArchived is %s',
    async (includeArchived) => {
      await expect(requested(includeArchived)).resolves.toEqual([cards]);
    },
  );
});
