import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';

@Injectable()
export class FinanceApiService {
  private readonly baseUrl: string;
  private readonly serviceKey: string;

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {
    this.baseUrl =
      this.config.get('FINANCE_API_URL') || 'http://localhost:3000/api';
    this.serviceKey = this.config.get('SERVICE_API_KEY') || '';
  }

  private headers(userId?: number) {
    return {
      'x-service-key': this.serviceKey,
      ...(userId !== undefined ? { 'x-user-id': String(userId) } : {}),
    };
  }

  async resolveUserByChannel(
    channel: string,
    chatId: string,
  ): Promise<{ userId: number | null }> {
    const { data } = await firstValueFrom(
      this.http.get<{ userId: number | null }>(
        `${this.baseUrl}/transactions/channels/resolve`,
        {
          params: { channel, chatId },
          headers: this.headers(),
        },
      ),
    );
    return data;
  }

  // No x-user-id: until this succeeds the chat belongs to nobody.
  async redeemLinkToken(
    channel: string,
    chatId: string,
    code: string,
  ): Promise<{ userId: number; account: string }> {
    const { data } = await firstValueFrom(
      this.http.post<{ userId: number; account: string }>(
        `${this.baseUrl}/transactions/channels/link-tokens/redeem`,
        { channel, code, chatId },
        { headers: this.headers() },
      ),
    );
    return data;
  }

  // The API leaves hidden cards out unless asked, and only the exact text
  // `true` asks.
  async getCreditCards(
    userId: number,
    includeArchived = false,
  ): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.get<unknown>(`${this.baseUrl}/transactions/credit-cards`, {
        params: includeArchived ? { includeArchived: 'true' } : undefined,
        headers: this.headers(userId),
      }),
    );
    return data;
  }

  async getMonthByDate(userId: number, date: string): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.get<unknown>(`${this.baseUrl}/months/byDate/${date}`, {
        headers: this.headers(userId),
      }),
    );
    return data;
  }

  // An empty body, not a 404, when the user has no such month.
  async getMonthById(userId: number, monthId: number): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.get<unknown>(`${this.baseUrl}/months/${monthId}`, {
        headers: this.headers(userId),
      }),
    );
    return data;
  }

  async generateMonth(userId: number, date: string): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.post<unknown>(
        `${this.baseUrl}/months/generate/${date}`,
        {},
        {
          headers: this.headers(userId),
        },
      ),
    );
    return data;
  }

  async getExpenses(userId: number): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.get<unknown>(`${this.baseUrl}/expenses`, {
        headers: this.headers(userId),
      }),
    );
    return data;
  }

  async getExpenseTypes(userId: number): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.get<unknown>(`${this.baseUrl}/expenses/types`, {
        headers: this.headers(userId),
      }),
    );
    return data;
  }

  async createExpense(
    userId: number,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.post<unknown>(`${this.baseUrl}/expenses`, body, {
        headers: this.headers(userId),
      }),
    );
    return data;
  }

  async updateExpense(
    userId: number,
    expenseId: number,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.patch<unknown>(`${this.baseUrl}/expenses/${expenseId}`, body, {
        headers: this.headers(userId),
      }),
    );
    return data;
  }

  async addExpenseToMonth(
    userId: number,
    monthId: number,
    expenseId: number,
  ): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.post<unknown>(
        `${this.baseUrl}/months/${monthId}/addExpense/${expenseId}`,
        {},
        {
          headers: this.headers(userId),
        },
      ),
    );
    return data;
  }

  async updateMonthExpense(
    userId: number,
    monthId: number,
    monthExpenseId: number,
    body: { amount?: number; paid?: boolean; creditCard?: boolean },
  ): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.patch<unknown>(
        `${this.baseUrl}/months/${monthId}/monthExpenses/${monthExpenseId}`,
        body,
        {
          headers: this.headers(userId),
        },
      ),
    );
    return data;
  }

  async getBudgetMonth(
    userId: number,
    year: number,
    month: number,
  ): Promise<unknown> {
    const { data } = await firstValueFrom(
      this.http.get<unknown>(`${this.baseUrl}/budget/${year}/${month}`, {
        headers: this.headers(userId),
      }),
    );
    return data;
  }
}
