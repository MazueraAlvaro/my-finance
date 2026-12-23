// The fake API is async like the real one, with nothing to await.
/* eslint-disable @typescript-eslint/require-await */
import type { FinanceApiService } from '../finance-api/finance-api.service';
import {
  MonthMark,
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
  description: string;
  creditCardId: number | null;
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
  // What the estimator seeds a new row with. Without history it is the line's
  // own amount, which is the default here.
  seed = undefined as number | undefined,
} = {}) {
  const lines = expenses.map((line) => ({ ...line }));
  const monthExpenses = rows.map((row) => ({ ...row }));
  let nextLineId = 77;
  let nextRowId = 500;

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
      const line = {
        id: nextLineId++,
        name: body.name,
        amount: body.amount,
        description: body.description,
        creditCardId: body.creditCardId ?? null,
      };
      lines.push(line);
      return { ...line };
    }),
    addExpenseToMonth: jest.fn(
      async (_userId: number, _monthId: number, expenseId: number) => {
        if (monthExpenses.some((row) => row.expenseId === expenseId)) {
          throw httpError(403);
        }
        const amount = seed ?? lines.find((l) => l.id === expenseId)!.amount;
        monthExpenses.push({ id: nextRowId++, expenseId, amount });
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

// The mark store, in memory, keyed "userId:month:expenseId".
function fakeMarks(initial: Record<string, MonthMark> = {}) {
  const values = new Map(Object.entries(initial));
  const key = (userId: number, month: string, expenseId: number) =>
    `${userId}:${month}:${expenseId}`;
  return {
    values,
    get: jest.fn<Promise<MonthMark | null>, [number, string, number]>(
      async (...args) => values.get(key(...args)) ?? null,
    ),
    set: jest.fn<Promise<void>, [number, string, number, MonthMark]>(
      async (userId, month, expenseId, mark) => {
        values.set(key(userId, month, expenseId), mark);
      },
    ),
  } satisfies MonthMarks & { values: Map<string, MonthMark> };
}

// December's mark of line 30, and the one of a bot that has already written it.
const DECEMBER = '1:2026-12-01:30';
const alreadyWritten = () => fakeMarks({ [DECEMBER]: 'done' });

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

// A line the bot created, and one the owner declared in the dashboard.
const botLine = (
  id: number,
  name: string,
  amount: number,
  creditCardId: number | null = 2,
): Line => ({
  id,
  name,
  amount,
  creditCardId,
  description: 'Registrado desde Telegram',
});
const declaredLine = (
  id: number,
  name: string,
  amount: number,
  creditCardId: number | null = null,
): Line => ({ id, name, amount, creditCardId, description: 'Contrato' });

const existingLine = botLine(30, 'Mercado VISA BdO', 120000);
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
      expenses: [botLine(30, 'Mercado cuenta', 1, null)],
    });

    const result = await register(api);

    expect(api.createExpense).toHaveBeenCalledWith(1, {
      name: 'Mercado VISA BdO',
      description: 'Registrado desde Telegram',
      amount: 0,
      isRecurring: true,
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
        botLine(30, 'Mercado VISA BdO', 600000),
        botLine(31, 'Restaurantes VISA BdO', 300000),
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
    expect(marks.values.get('1:2027-01-01:30')).toBe('done');
  });

  it('writes nothing over a row when the marker cannot be read', async () => {
    const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });
    const marks = fakeMarks();
    marks.get.mockRejectedValue(new Error('redis down'));

    await expect(register(api, {}, marks)).rejects.toThrow('redis down');

    expect(api.updateMonthExpense).not.toHaveBeenCalled();
  });

  describe('the mark of a line in a month', () => {
    // A month the dashboard generated: line 30 holds a projection.
    const SEED = 600000;
    const seeded = () =>
      fakeApi({
        expenses: [{ ...existingLine, amount: SEED }],
        rows: [{ ...existingRow, amount: SEED }],
      });

    // The API applies the write, but the answer never arrives.
    const timeOutAfterApplying = (api: ReturnType<typeof fakeApi>) => {
      const apply = api.updateMonthExpense.getMockImplementation()!;
      api.updateMonthExpense.mockImplementationOnce(async (...args) => {
        await apply(...args);
        throw new Error('timeout');
      });
    };

    it.each<[string, MonthMark | null, number]>([
      ['replaces when there is no mark', null, 80000],
      ['adds when the mark is done', 'done', SEED + 80000],
      ['replaces when the row still holds the pending seed', SEED, 80000],
      ['adds when the row differs from the pending seed', 1, SEED + 80000],
    ])('%s', async (_name, mark, total) => {
      const marks = fakeMarks(mark === null ? {} : { [DECEMBER]: mark });

      const result = await register(seeded(), {}, marks);

      expect(result.newMonthTotal).toBe(total);
      expect(marks.values.get(DECEMBER)).toBe('done');
    });

    it('holds the seed before the row is written', async () => {
      const api = seeded();
      const marks = fakeMarks();
      let during: MonthMark | undefined;
      api.updateMonthExpense.mockImplementationOnce(async () => {
        during = marks.values.get(DECEMBER);
        return {};
      });

      await register(api, {}, marks);

      expect(during).toBe(SEED);
    });

    it('replaces on the resend of a first write that never landed', async () => {
      const api = seeded();
      const marks = fakeMarks();
      api.updateMonthExpense.mockRejectedValueOnce(httpError(500));

      await expect(register(api, {}, marks)).rejects.toThrow('HTTP 500');

      await expect(register(api, {}, marks)).resolves.toMatchObject({
        newMonthTotal: 80000,
      });
    });

    it('adds after a first write that landed but timed out', async () => {
      const api = seeded();
      const marks = fakeMarks();
      timeOutAfterApplying(api);

      await expect(register(api, {}, marks)).rejects.toThrow('timeout');

      await expect(
        register(api, { amount: 20000 }, marks),
      ).resolves.toMatchObject({ newMonthTotal: 100000 });
    });

    it('keeps the real spending if the write after that one fails too', async () => {
      const api = seeded();
      const marks = fakeMarks();
      timeOutAfterApplying(api);
      await expect(register(api, {}, marks)).rejects.toThrow('timeout');
      api.updateMonthExpense.mockRejectedValueOnce(httpError(500));
      await expect(register(api, {}, marks)).rejects.toThrow('HTTP 500');

      await expect(
        register(api, { amount: 20000 }, marks),
      ).resolves.toMatchObject({ newMonthTotal: 100000 });
    });

    describe('when the row already equals the purchase', () => {
      // A subscription: the estimator seeds its row with the very price.
      const PRICE = SEED;

      // Fails once the write that carries the purchase, whatever its place.
      const failPurchaseWrite = (api: ReturnType<typeof fakeApi>) => {
        const apply = api.updateMonthExpense.getMockImplementation()!;
        let failed = false;
        api.updateMonthExpense.mockImplementation(async (...args) => {
          if (!failed && args[3].amount === PRICE) {
            failed = true;
            throw httpError(500);
          }
          return apply(...args);
        });
      };

      it('records it once when a failed write is sent again', async () => {
        const api = seeded();
        const marks = fakeMarks();
        failPurchaseWrite(api);
        await expect(register(api, { amount: PRICE }, marks)).rejects.toThrow(
          'HTTP 500',
        );

        await expect(
          register(api, { amount: PRICE }, marks),
        ).resolves.toMatchObject({ newMonthTotal: PRICE });
      });

      it('leaves the row holding the projection if the write is never sent again', async () => {
        const api = seeded();
        failPurchaseWrite(api);

        await expect(
          register(api, { amount: PRICE }, fakeMarks()),
        ).rejects.toThrow('HTTP 500');

        // One peso above it, and never 0.
        const month = await api.getMonthByDate();
        expect(month.monthExpenses[0].amount).toBe(PRICE + 1);
      });

      it('nudges the row, then keeps that as the seed, then writes', async () => {
        const api = seeded();
        const marks = fakeMarks();

        await register(api, { amount: PRICE }, marks);

        expect(
          api.updateMonthExpense.mock.calls.map((c) => c[3] as object),
        ).toEqual([{ amount: PRICE + 1 }, { amount: PRICE, creditCard: true }]);
        expect(marks.set.mock.calls.map((c) => c[3])).toEqual([
          PRICE + 1,
          'done',
        ]);
        const [nudge, write] = api.updateMonthExpense.mock.invocationCallOrder;
        const [pending] = marks.set.mock.invocationCallOrder;
        expect(pending).toBeGreaterThan(nudge);
        expect(pending).toBeLessThan(write);
      });

      it('records it once if the mark cannot be saved after the nudge', async () => {
        const api = seeded();
        const marks = fakeMarks();
        marks.set.mockRejectedValueOnce(new Error('redis down'));
        await expect(register(api, { amount: PRICE }, marks)).rejects.toThrow(
          'redis down',
        );

        await expect(
          register(api, { amount: PRICE }, marks),
        ).resolves.toMatchObject({ newMonthTotal: PRICE });
      });

      it('does not nudge a row it is adding to', async () => {
        const api = seeded();

        const result = await register(api, { amount: PRICE }, alreadyWritten());

        expect(result.newMonthTotal).toBe(2 * PRICE);
        expect(api.updateMonthExpense).toHaveBeenCalledTimes(1);
      });
    });

    it('writes no amount if it cannot be saved first', async () => {
      const api = seeded();
      const marks = fakeMarks();
      marks.set.mockRejectedValue(new Error('redis down'));

      await expect(register(api, {}, marks)).rejects.toThrow('redis down');

      expect(api.updateMonthExpense).not.toHaveBeenCalled();
    });

    it('still reports the purchase if it cannot be closed afterwards', async () => {
      const api = seeded();
      const marks = fakeMarks();
      const save = marks.set.getMockImplementation()!;
      marks.set
        .mockImplementationOnce(save)
        .mockRejectedValueOnce(new Error('redis down'));

      await expect(register(api, {}, marks)).resolves.toMatchObject({
        newMonthTotal: 80000,
      });
      // Left pending, it still reads right: the row moved off the seed.
      await expect(
        register(api, { amount: 20000 }, marks),
      ).resolves.toMatchObject({ newMonthTotal: 100000 });
    });
  });

  describe('a brand new line', () => {
    it('keeps the seed as pending, and not done, while its row is written', async () => {
      const api = fakeApi();
      const marks = fakeMarks();
      let during: MonthMark | undefined;
      api.updateMonthExpense.mockImplementationOnce(async () => {
        during = marks.values.get('1:2026-12-01:77');
        return {};
      });

      await register(api, {}, marks);

      expect(during).toBe(0);
    });

    it('records the purchase once when a failed first write is sent again', async () => {
      const api = fakeApi();
      const marks = fakeMarks();
      api.updateMonthExpense.mockRejectedValueOnce(httpError(500));
      await expect(register(api, {}, marks)).rejects.toThrow('HTTP 500');

      const retry = await register(api, {}, marks);

      expect(retry.newMonthTotal).toBe(80000);
      expect(api.createExpense).toHaveBeenCalledTimes(1);
      expect(api.updateExpense).toHaveBeenLastCalledWith(1, 77, {
        amount: 80000,
      });
    });

    it('gets its amount only after its row is written', async () => {
      const api = fakeApi();

      await register(api);

      expect(api.updateExpense).toHaveBeenCalledWith(1, 77, { amount: 80000 });
      expect(api.updateExpense.mock.invocationCallOrder[0]).toBeGreaterThan(
        api.updateMonthExpense.mock.invocationCallOrder[0],
      );
    });
  });

  describe('lines the bot did not create', () => {
    const rent = () =>
      fakeApi({
        expenses: [declaredLine(40, 'Arriendo', 2500000)],
        rows: [{ id: 600, expenseId: 40, amount: 2500000 }],
      });

    it('refuses the registration and writes nothing', async () => {
      const api = rent();

      await expect(
        register(api, { name: 'arriendo', creditCardId: null }),
      ).rejects.toThrow(/Arriendo.*does not have the description/);

      expect(api.generateMonth).not.toHaveBeenCalled();
      expect(api.createExpense).not.toHaveBeenCalled();
      expect(api.addExpenseToMonth).not.toHaveBeenCalled();
      expect(api.updateMonthExpense).not.toHaveBeenCalled();
      expect(api.updateExpense).not.toHaveBeenCalled();
    });

    it('prefers its own line when a declared one shares name and medium', async () => {
      const api = fakeApi({
        expenses: [
          declaredLine(40, 'Mercado VISA BdO', 900000, 2),
          existingLine,
        ],
      });

      await expect(register(api)).resolves.toMatchObject({ expenseId: 30 });
    });
  });

  describe('medium', () => {
    it('creates its own account line beside a card line of the same name', async () => {
      const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });

      const result = await register(api, { creditCardId: null });

      expect(result).toMatchObject({ createdLine: true, expenseId: 77 });
      expect(api.createExpense.mock.calls[0][1]).not.toHaveProperty(
        'creditCardId',
      );
      expect(api.updateMonthExpense).not.toHaveBeenCalledWith(
        1,
        MONTH_ID,
        400,
        expect.anything(),
      );
    });

    it('creates its own card line beside an account line or another card', async () => {
      const api = fakeApi({
        expenses: [
          botLine(30, 'Mercado VISA BdO', 1, null),
          botLine(31, 'Mercado VISA BdO', 1, 3),
        ],
      });

      const result = await register(api);

      expect(result.createdLine).toBe(true);
      expect(api.createExpense.mock.calls[0][1].creditCardId).toBe(2);
    });
  });

  describe('messages arriving together', () => {
    it('keeps both purchases on an existing line', async () => {
      const api = fakeApi({ expenses: [existingLine], rows: [existingRow] });
      const marks = alreadyWritten();

      await Promise.all([
        register(api, { amount: 80000 }, marks),
        register(api, { amount: 20000 }, marks),
      ]);

      expect(api.updateMonthExpense).toHaveBeenLastCalledWith(
        1,
        MONTH_ID,
        400,
        { amount: 220000, creditCard: true },
      );
    });

    it('creates and adds a new line only once', async () => {
      const api = fakeApi();
      const marks = fakeMarks();

      const [, second] = await Promise.all([
        register(api, { amount: 80000 }, marks),
        register(api, { amount: 20000 }, marks),
      ]);

      expect(api.createExpense).toHaveBeenCalledTimes(1);
      expect(api.addExpenseToMonth).toHaveBeenCalledTimes(1);
      expect(second.newMonthTotal).toBe(100000);
    });

    it('goes on with the next one after a failure', async () => {
      const api = fakeApi();
      const marks = fakeMarks();
      api.updateMonthExpense.mockRejectedValueOnce(httpError(500));

      const [first, second] = await Promise.allSettled([
        register(api, {}, marks),
        register(api, { amount: 20000 }, marks),
      ]);

      expect(first.status).toBe('rejected');
      expect(second).toMatchObject({ value: { newMonthTotal: 20000 } });
    });

    it('does not make one user wait for another', async () => {
      const stuck = fakeApi();
      stuck.getExpenses.mockReturnValue(new Promise(() => {}));
      void register(stuck, { userId: 8 });

      await expect(register(fakeApi(), { userId: 9 })).resolves.toMatchObject({
        newMonthTotal: 80000,
      });
    });
  });
});
