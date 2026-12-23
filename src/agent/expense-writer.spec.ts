// The fake API is async like the real one, with nothing to await.
/* eslint-disable @typescript-eslint/require-await */
import type { FinanceApiService } from '../finance-api/finance-api.service';
import {
  MonthMarks,
  registerExpense,
  RegisterExpenseInput,
} from './expense-writer';

interface Row {
  id: number;
  expenseId: number;
  amount: number;
}

interface Line {
  id: number;
  name: string;
  amount: number;
}

const MONTH_ID = 12;

const httpError = (status: number) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status } });

// A month as the API keeps it, so that a second registration sees the first.
// By default the month already exists (generate answers 403).
function fakeApi({
  monthExists = true,
  expenses = [] as Line[],
  rows = [] as Row[],
  seed = 0,
} = {}) {
  const lines = expenses.map((line) => ({ ...line }));
  const monthExpenses = rows.map((row) => ({ ...row }));

  const api = {
    generateMonth: jest.fn(async () => {
      if (monthExists) throw httpError(403);
      return {};
    }),
    getMonthByDate: jest.fn(async () => ({
      id: MONTH_ID,
      monthExpenses: monthExpenses.map((row) => ({ ...row })),
    })),
    getExpenses: jest.fn(async () => lines.map((line) => ({ ...line }))),
    createExpense: jest.fn(async (_userId: number, body: any) => {
      const line = { id: 77, name: body.name, amount: body.amount };
      lines.push(line);
      return { ...line };
    }),
    addExpenseToMonth: jest.fn(
      async (_userId: number, _monthId: number, expenseId: number) => {
        if (monthExpenses.some((row) => row.expenseId === expenseId)) {
          throw httpError(403);
        }
        monthExpenses.push({ id: 500, expenseId, amount: seed });
        return {};
      },
    ),
    updateMonthExpense: jest.fn(
      async (_u: number, _m: number, rowId: number, body: any) => {
        Object.assign(monthExpenses.find((row) => row.id === rowId)!, body);
        return {};
      },
    ),
    updateExpense: jest.fn(async (_u: number, id: number, body: any) => {
      Object.assign(lines.find((line) => line.id === id)!, body);
      return {};
    }),
  };
  return api;
}

// The marker store, in memory. `written` lists what the bot has already
// written before the test starts, as "userId:month:expenseId".
function fakeMarks(written: string[] = []) {
  const keys = new Set(written);
  const key = (userId: number, month: string, expenseId: number) =>
    `${userId}:${month}:${expenseId}`;
  return {
    has: jest.fn<Promise<boolean>, [number, string, number]>(async (...args) =>
      keys.has(key(...args)),
    ),
    set: jest.fn<Promise<void>, [number, string, number]>(async (...args) => {
      keys.add(key(...args));
    }),
  } satisfies MonthMarks;
}

// The bot has already written line 30 in December.
const alreadyWritten = () => fakeMarks(['1:2026-12-01:30']);

const register = (
  api: ReturnType<typeof fakeApi>,
  overrides: Partial<RegisterExpenseInput> = {},
  marks = fakeMarks(),
) =>
  registerExpense(api as unknown as FinanceApiService, marks, {
    userId: 1,
    name: 'Mercado VISA BdO',
    amount: 80000,
    date: new Date(2026, 11, 22),
    creditCardId: 2,
    expenseTypeId: 4,
    ...overrides,
  });

const existingLine = { id: 30, name: 'Mercado VISA BdO', amount: 120000 };
const existingRow = { id: 400, expenseId: 30, amount: 120000 };

describe('registerExpense', () => {
  it('generates the month if it does not exist, and then writes', async () => {
    const api = fakeApi({ monthExists: false });

    await register(api);

    expect(api.generateMonth).toHaveBeenCalledWith(1, '2026-12-01');
    expect(api.getMonthByDate).toHaveBeenCalledWith(1, '2026-12-01');
    expect(api.updateMonthExpense).toHaveBeenCalledTimes(1);
  });

  it('treats a 403 from generate as a month that already exists', async () => {
    const api = fakeApi({ monthExists: true });

    await expect(register(api)).resolves.toMatchObject({
      newMonthTotal: 80000,
    });
  });

  it('does not write anything when generating the month fails otherwise', async () => {
    const api = fakeApi();
    api.generateMonth.mockRejectedValue(httpError(401));

    await expect(register(api)).rejects.toThrow('HTTP 401');

    expect(api.createExpense).not.toHaveBeenCalled();
    expect(api.addExpenseToMonth).not.toHaveBeenCalled();
    expect(api.updateMonthExpense).not.toHaveBeenCalled();
  });

  it('takes the month from the local components of the date', async () => {
    const api = fakeApi();

    await register(api, { date: new Date(2026, 11, 31, 23, 30) });

    expect(api.generateMonth).toHaveBeenCalledWith(1, '2026-12-01');
    expect(api.createExpense.mock.calls[0][1]).toMatchObject({
      dueDay: 31,
      startAt: '2026-12-01',
    });
  });

  it('reuses an existing expense line and adds to its month row', async () => {
    const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });

    const result = await register(
      api,
      { name: '  mercado visa bdo ' },
      alreadyWritten(),
    );

    expect(api.createExpense).not.toHaveBeenCalled();
    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, MONTH_ID, 400, {
      amount: 200000,
      creditCard: true,
    });
    expect(result).toEqual({
      monthExpenseId: 400,
      expenseId: 30,
      lineName: 'Mercado VISA BdO',
      createdLine: false,
      newMonthTotal: 200000,
    });
  });

  it('creates a projectable monthly line when none matches', async () => {
    const api = fakeApi({
      expenses: [{ id: 30, name: 'Mercado cuenta', amount: 1 }],
    });

    const result = await register(api);

    expect(api.createExpense).toHaveBeenCalledWith(1, {
      name: 'Mercado VISA BdO',
      description: 'Registrado desde Telegram',
      amount: 80000,
      isRecurring: false,
      dueDay: 22,
      startAt: '2026-12-01',
      expenseType: 4,
      frequency: 'MONTHLY',
      projectable: true,
      creditCardId: 2,
    });
    expect(api.addExpenseToMonth).toHaveBeenCalledWith(1, MONTH_ID, 77);
    expect(result).toEqual({
      monthExpenseId: 500,
      expenseId: 77,
      lineName: 'Mercado VISA BdO',
      createdLine: true,
      newMonthTotal: 80000,
    });
  });

  it('patches the amount after adding the line to the month', async () => {
    // The API seeds the new row with last month's total.
    const api = fakeApi({ expenses: [existingLine], seed: 120000 });

    const result = await register(api);

    expect(api.addExpenseToMonth).toHaveBeenCalledWith(1, MONTH_ID, 30);
    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, MONTH_ID, 500, {
      amount: 80000,
      creditCard: true,
    });
    expect(result.newMonthTotal).toBe(80000);
  });

  it('replaces the seed of a row born with the month it has just generated', async () => {
    const api = fakeApi({
      monthExists: false,
      expenses: [existingLine],
      rows: [existingRow],
    });

    const result = await register(api);

    expect(api.addExpenseToMonth).not.toHaveBeenCalled();
    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, MONTH_ID, 400, {
      amount: 80000,
      creditCard: true,
    });
    expect(result.newMonthTotal).toBe(80000);
  });

  it('writes creditCard true and the creditCardId for a card purchase', async () => {
    const api = fakeApi();

    await register(api, { creditCardId: 2 });

    expect(api.createExpense.mock.calls[0][1].creditCardId).toBe(2);
    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, MONTH_ID, 500, {
      amount: 80000,
      creditCard: true,
    });
  });

  it('writes creditCard false and no creditCardId for an account purchase', async () => {
    const api = fakeApi();

    await register(api, { name: 'Mercado cuenta', creditCardId: null });

    expect(api.createExpense.mock.calls[0][1]).not.toHaveProperty(
      'creditCardId',
    );
    // The money has already left the account.
    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, MONTH_ID, 500, {
      amount: 80000,
      creditCard: false,
      paid: true,
    });
  });

  it('sums a second registration of the same kind on the same day', async () => {
    const api = fakeApi();

    const marks = fakeMarks();

    await register(api, {}, marks);
    const second = await register(api, { amount: 20000 }, marks);

    expect(api.createExpense).toHaveBeenCalledTimes(1);
    expect(api.addExpenseToMonth).toHaveBeenCalledTimes(1);
    expect(api.updateMonthExpense).toHaveBeenLastCalledWith(1, MONTH_ID, 500, {
      amount: 100000,
      creditCard: true,
    });
    expect(second).toMatchObject({ createdLine: false, newMonthTotal: 100000 });
  });

  it('keeps the amount of the line at the latest month total', async () => {
    const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });

    await register(api, {}, alreadyWritten());

    expect(api.updateExpense).toHaveBeenCalledWith(1, 30, { amount: 200000 });
  });

  it('still reports the purchase as registered if the line amount cannot be updated', async () => {
    const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });
    api.updateExpense.mockRejectedValue(httpError(500));

    await expect(register(api, {}, alreadyWritten())).resolves.toMatchObject({
      newMonthTotal: 200000,
    });
  });

  it('replaces a seeded projection on the first write of the month', async () => {
    // The owner opened the dashboard: the month already holds a projection.
    const api = fakeApi({
      expenses: [{ ...existingLine, amount: 600000 }],
      rows: [{ ...existingRow, amount: 600000 }],
    });

    const result = await register(api);

    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, MONTH_ID, 400, {
      amount: 80000,
      creditCard: true,
    });
    expect(result.newMonthTotal).toBe(80000);
  });

  it('adds to the row on the second write of the same line in the month', async () => {
    const api = fakeApi({
      expenses: [{ ...existingLine, amount: 600000 }],
      rows: [{ ...existingRow, amount: 600000 }],
    });
    const marks = fakeMarks();

    await register(api, {}, marks);
    const second = await register(api, { amount: 20000 }, marks);

    expect(second.newMonthTotal).toBe(100000);
  });

  it('marks each line on its own', async () => {
    const api = fakeApi({
      expenses: [
        { id: 30, name: 'Mercado VISA BdO', amount: 600000 },
        { id: 31, name: 'Restaurantes VISA BdO', amount: 300000 },
      ],
      rows: [
        { id: 400, expenseId: 30, amount: 600000 },
        { id: 401, expenseId: 31, amount: 300000 },
      ],
    });
    const marks = fakeMarks();

    await register(api, { name: 'Restaurantes VISA BdO' }, marks);
    const result = await register(api, { amount: 50000 }, marks);

    expect(result.newMonthTotal).toBe(50000);
  });

  it('marks the line under the month of the purchase', async () => {
    const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });
    const marks = alreadyWritten();

    const result = await register(api, { date: new Date(2027, 0, 3) }, marks);

    expect(result.newMonthTotal).toBe(80000);
    expect(marks.set).toHaveBeenCalledWith(1, '2027-01-01', 30);
  });

  it('does not mark a line whose row could not be written', async () => {
    const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });
    api.updateMonthExpense.mockRejectedValueOnce(httpError(500));
    const marks = fakeMarks();

    await expect(register(api, {}, marks)).rejects.toThrow('HTTP 500');
    const retry = await register(api, {}, marks);

    expect(retry.newMonthTotal).toBe(80000);
  });

  it('writes nothing over a row when the marker cannot be read', async () => {
    const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });
    const marks = fakeMarks();
    marks.has.mockRejectedValue(new Error('redis down'));

    await expect(register(api, {}, marks)).rejects.toThrow('redis down');

    expect(api.updateMonthExpense).not.toHaveBeenCalled();
  });

  it('still reports the purchase as registered if it cannot be marked', async () => {
    const api = fakeApi();
    const marks = fakeMarks();
    marks.set.mockRejectedValue(new Error('redis down'));

    await expect(register(api, {}, marks)).resolves.toMatchObject({
      newMonthTotal: 80000,
    });
  });
});
