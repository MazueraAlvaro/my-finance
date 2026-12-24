// The fakes are async like what they stand for, with nothing to await, and
// loosely typed: only what is asserted is declared.
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return */
import type Anthropic from '@anthropic-ai/sdk';
import { AgentService } from './agent.service';
import { agentTools } from './agent.tools';

const BOT_LINE = 'Registrado desde Telegram';

const CARDS = [
  {
    id: 1,
    name: 'VISA Bancolombia',
    closingDay: 31,
    isAccount: false,
    transactions: [{ id: 9 }],
  },
  { id: 2, name: 'VISA BdO', closingDay: 15, isAccount: false },
  { id: 4, name: 'Ahorros Bancolombia', closingDay: 30, isAccount: true },
];

const httpError = (status: number) =>
  Object.assign(new Error(`HTTP ${status}`), {
    response: { status },
    config: { method: 'get' },
  });

// The shape axios gives a request that never got an answer.
const netError = (code: string, method: string) =>
  Object.assign(new Error(code), { code, config: { method } });

// A month as the API keeps it, so that reads after a write see it.
function fakeApi(rows: any[] = []) {
  const monthExpenses = rows.map((row) => ({ ...row }));
  let nextRowId = 500;
  return {
    getCreditCards: jest.fn(async () => CARDS),
    getExpenseTypes: jest.fn(async () => [
      { id: 3, name: 'Alimentación', code: 'FOOD', description: 'x' },
    ]),
    getExpenses: jest.fn(async () => [] as any[]),
    createExpense: jest.fn(async (_u: number, body: any) => ({
      id: 77,
      name: body.name,
      description: body.description,
      creditCardId: body.creditCardId ?? null,
    })),
    generateMonth: jest.fn(async (): Promise<unknown> => {
      throw httpError(403);
    }),
    getMonthByDate: jest.fn(async () => ({
      id: 12,
      monthIncomes: [{ amount: 1_000_000, received: true }],
      monthExpenses: monthExpenses.map((row) => ({ ...row })),
    })),
    getMonthById: jest.fn(async () => ({
      id: 12,
      month: '2026-12-01',
      monthExpenses: monthExpenses.map((row) => ({ ...row })),
    })),
    addExpenseToMonth: jest.fn(
      async (_u: number, _m: number, expenseId: number) => {
        monthExpenses.push({
          id: nextRowId++,
          expenseId,
          amount: 0,
          paid: false,
          creditCard: false,
          creditCardId: null,
        });
        return {};
      },
    ),
    updateMonthExpense: jest.fn(
      async (_u: number, _m: number, rowId: number, body: any) => {
        Object.assign(
          monthExpenses.find((row) => row.id === rowId) ?? {},
          body,
        );
        return {};
      },
    ),
    updateExpense: jest.fn(async () => ({})),
    getBudgetMonth: jest.fn(
      async (_u: number, year: number, month: number) => ({
        year,
        month,
        freeAmount: year * 100 + month,
        cardPayments: [
          {
            creditCardId: 1,
            baseline: 4_300_000,
            declared: [{ estimate: { amount: 80_000 } }],
          },
          {
            creditCardId: 2,
            baseline: 0,
            declared: [{ estimate: { amount: month } }],
          },
        ],
      }),
    ),
  };
}

const toolUse = (name: string, input: unknown, id = name) => ({
  type: 'tool_use',
  id,
  name,
  input,
});

// Runs one message through the agent loop, with a model that asks for the
// given tool calls turn by turn and then answers with text.
function makeAgent(
  api: ReturnType<typeof fakeApi>,
  turns: ReturnType<typeof toolUse>[][],
  { failAfter = false, silent = false } = {},
) {
  const results: any[] = [];
  let turn = 0;
  const llm = {
    chat: jest.fn(async (_s: string, messages: Anthropic.MessageParam[]) => {
      const last = messages[messages.length - 1].content;
      if (turn > 0 && Array.isArray(last)) {
        for (const block of last as Anthropic.ToolResultBlockParam[]) {
          results.push(JSON.parse(block.content as string));
        }
      }
      const calls = turns[turn++];
      if (calls) return { stop_reason: 'tool_use', content: calls };
      if (failAfter) throw new Error('LLM down');
      return {
        stop_reason: 'end_turn',
        content: silent ? [] : [{ type: 'text', text: 'ok' }],
      };
    }),
  };
  const conversation = {
    getHistory: jest.fn(async () => []),
    addMessages: jest.fn(async () => undefined),
    wasAlertedToday: jest.fn(async () => false),
    markAlertedToday: jest.fn(async () => undefined),
    wasPlanShortTold: jest.fn(async () => false),
    markPlanShortTold: jest.fn(async () => undefined),
  };
  const marks = {
    get: jest.fn(async () => null),
    set: jest.fn(async () => undefined),
  };
  const agent = new AgentService(
    llm as any,
    conversation as any,
    api as any,
    marks as any,
  );
  return { agent, results, conversation };
}

async function run(...args: Parameters<typeof makeAgent>) {
  const { agent, results, conversation } = makeAgent(...args);
  const reply = await agent.handleMessage(1, 'hola');
  return { results, reply, conversation };
}

const call = async (
  api: ReturnType<typeof fakeApi>,
  name: string,
  input: unknown,
) => (await run(api, [[toolUse(name, input)]])).results[0];

const purchase = (extra: Record<string, unknown> = {}) => ({
  name: 'Mercado',
  amount: 80_000,
  date: '2026-12-22',
  paidWith: 'cuenta',
  expenseTypeId: 3,
  ...extra,
});

const noWrites = (api: ReturnType<typeof fakeApi>) => {
  expect(api.generateMonth).not.toHaveBeenCalled();
  expect(api.createExpense).not.toHaveBeenCalled();
  expect(api.addExpenseToMonth).not.toHaveBeenCalled();
  expect(api.updateMonthExpense).not.toHaveBeenCalled();
};

describe('agentTools', () => {
  const tool = (name: string) => agentTools.find((t) => t.name === name)!;

  it('exposes exactly the five tools of the design', () => {
    expect(agentTools.map((t) => t.name).sort()).toEqual([
      'budget_status',
      'get_cards_and_accounts',
      'list_month_expenses',
      'mark_expense_paid',
      'register_expense',
    ]);
  });

  it('exposes no tool that reads or writes the transaction table', () => {
    expect(JSON.stringify(agentTools)).not.toMatch(
      /transac|notificaci|bancari/i,
    );
  });

  it('requires paidWith on register_expense', () => {
    expect(tool('register_expense').input_schema.required).toContain(
      'paidWith',
    );
  });
});

describe('executeTool', () => {
  afterEach(() => jest.useRealTimers());

  it('registers an account purchase as cash when paidWith is an account row', async () => {
    const api = fakeApi();
    const result = await call(
      api,
      'register_expense',
      purchase({ paidWith: '4' }),
    );

    expect(api.createExpense.mock.calls[0][1]).not.toHaveProperty(
      'creditCardId',
    );
    expect(api.updateMonthExpense.mock.calls[0][3]).toEqual({
      amount: 80_000,
      creditCard: false,
      paid: true,
    });
    expect(result.statement).toBeNull();
  });

  it('reads the statement month budget for a card purchase and reports consumption', async () => {
    const api = fakeApi();
    const result = await call(
      api,
      'register_expense',
      purchase({ paidWith: '1', date: '2026-10-22' }),
    );

    expect(api.updateMonthExpense.mock.calls[0][3]).toEqual({
      amount: 80_000,
      creditCard: true,
    });
    expect(api.getBudgetMonth).toHaveBeenCalledWith(1, 2026, 11);
    expect(result.statement).toEqual({ kind: 'exact', year: 2026, month: 11 });
    expect(result.consumption).toEqual([
      {
        year: 2026,
        month: 11,
        figures: { declared: 80_000, baseline: 4_300_000 },
      },
    ]);
    expect(result).not.toHaveProperty('alert');
  });

  it('reads both statement months for a card that closes mid month', async () => {
    const api = fakeApi();
    const result = await call(
      api,
      'register_expense',
      purchase({ paidWith: 2, date: '2026-10-05' }),
    );

    expect(result.statement.kind).toBe('range');
    expect(result.consumption).toEqual([
      { year: 2026, month: 11, figures: { declared: 11, baseline: 0 } },
      { year: 2026, month: 12, figures: { declared: 12, baseline: 0 } },
    ]);
  });

  it('queries the next year when the statement month rolls over', async () => {
    const api = fakeApi();
    await call(api, 'register_expense', purchase({ paidWith: '1' }));

    expect(api.getBudgetMonth).toHaveBeenCalledWith(1, 2027, 1);
  });

  it('returns the cash figure and no card figure for an account purchase', async () => {
    const api = fakeApi();
    const result = await call(api, 'register_expense', purchase());

    expect(api.getCreditCards).not.toHaveBeenCalled();
    expect(result.newMonthTotal).toBe(80_000);
    expect(result.cashBefore.cashLeft).toBe(1_000_000);
    expect(result.cashAfter.cashLeft).toBe(920_000);
    expect(result.freeAmount).toBe(202_612);
    expect(result.statement).toBeNull();
    expect(result.consumption).toBeNull();
    expect(api.getBudgetMonth).toHaveBeenCalledTimes(1);
  });

  it('still reports the purchase as registered when the figures cannot be read', async () => {
    const api = fakeApi();
    api.getBudgetMonth.mockRejectedValue(netError('ECONNABORTED', 'get'));
    const result = await call(api, 'register_expense', purchase());

    expect(result.registered).toBe(true);
    expect(result.figuresUnavailable).toBeDefined();
    expect(result).not.toHaveProperty('error');
  });

  it.each([
    ['an unknown card', { paidWith: '99' }],
    ['no payment medium', { paidWith: undefined }],
    ['an amount that is not a number', { amount: '80000' }],
    ['a zero amount', { amount: 0 }],
    ['an impossible date', { date: '2026-02-30' }],
  ])('writes nothing for %s', async (_name, extra) => {
    const api = fakeApi();
    const result = await call(api, 'register_expense', purchase(extra));

    expect(result.outcome).toBe('not_registered');
    noWrites(api);
  });

  it.each([
    ['a 401', httpError(401)],
    ['an unreachable API', netError('ECONNREFUSED', 'get')],
    ['a timed-out read', netError('ECONNABORTED', 'get')],
  ])(
    'reports the API error instead of claiming the expense was registered: %s',
    async (_name, error) => {
      const api = fakeApi();
      api.getExpenses.mockRejectedValue(error);
      const result = await call(api, 'register_expense', purchase());

      expect(result.outcome).toBe('not_registered');
      expect(result.error).toContain(error.message);
      expect(result).not.toHaveProperty('registered');
    },
  );

  it.each([
    ['a timeout', netError('ECONNABORTED', 'patch')],
    ['a dropped connection', netError('ECONNRESET', 'patch')],
    ['a 502', Object.assign(httpError(502), { config: { method: 'patch' } })],
  ])('never says "not saved" after %s on the write', async (_name, error) => {
    const api = fakeApi();
    api.updateMonthExpense.mockRejectedValue(error);
    const result = await call(api, 'register_expense', purchase());

    expect(result.outcome).toBe('unknown');
    expect(result.error).toMatch(/may have been registered/i);
    expect(result.error).toMatch(/dashboard/i);
    expect(result.error).not.toMatch(/nothing was written|not registered/i);
  });

  it('does not run a write again in the same message after an unknown outcome', async () => {
    const api = fakeApi();
    api.updateMonthExpense.mockRejectedValue(netError('ECONNABORTED', 'patch'));
    const { results } = await run(api, [
      [toolUse('register_expense', purchase(), 'a')],
      [toolUse('register_expense', purchase(), 'b')],
    ]);

    expect(api.updateMonthExpense).toHaveBeenCalledTimes(1);
    expect(results[1].outcome).toBe('not_attempted');
  });

  it('does not ask to resend when the model fails after a write', async () => {
    const api = fakeApi();
    const { reply, conversation } = await run(
      api,
      [[toolUse('register_expense', purchase())]],
      { failAfter: true },
    );

    expect(reply).toMatch(/dashboard/i);
    expect(conversation.addMessages).toHaveBeenCalled();
  });

  // The model is told to add nothing after a registration.
  it('confirms a write even when the model says nothing', async () => {
    const { reply } = await run(
      fakeApi(),
      [[toolUse('register_expense', purchase())]],
      { silent: true },
    );

    expect(reply).toContain('Listo: $80.000 de la cuenta');
    expect(reply).not.toMatch(/no pude/i);
  });

  it('still fails the message when the model fails before any write', async () => {
    await expect(run(fakeApi(), [], { failAfter: true })).rejects.toThrow(
      'LLM down',
    );
  });

  it('names the description that re-enables a refused line', async () => {
    const api = fakeApi();
    api.getExpenses.mockResolvedValue([
      { id: 5, name: 'Mercado', description: 'editado', creditCardId: null },
    ]);
    const result = await call(api, 'register_expense', purchase());

    expect(result.outcome).toBe('not_registered');
    expect(result.error).toContain(`"${BOT_LINE}"`);
    expect(result.error).not.toMatch(/not created by the bot/);
  });

  const owed = () =>
    fakeApi([
      {
        id: 34,
        expenseId: 8,
        amount: 4_300_000,
        expense: { name: 'VISA BdO' },
      },
    ]);
  const paying = { monthId: 12, monthExpenseId: 34 };

  it('marks a month expense row as paid, and names it', async () => {
    const api = owed();
    const result = await call(api, 'mark_expense_paid', paying);

    expect(api.getMonthById).toHaveBeenCalledWith(1, 12);
    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, 12, 34, {
      paid: true,
    });
    expect(result).toEqual({ markedPaid: true, name: 'VISA BdO' });
  });

  it('records the amount really paid', async () => {
    const api = owed();
    await call(api, 'mark_expense_paid', { ...paying, amount: 4_800_000 });

    expect(api.updateMonthExpense).toHaveBeenCalledWith(1, 12, 34, {
      paid: true,
      amount: 4_800_000,
    });
  });

  it('takes a null amount as not given', async () => {
    const api = owed();
    await call(api, 'mark_expense_paid', { ...paying, amount: null });

    expect(api.updateMonthExpense.mock.calls[0][3]).toEqual({ paid: true });
  });

  it.each(['4800000', 0, -1, 4.5])(
    'marks nothing with %p as the amount',
    async (amount) => {
      const api = owed();
      const result = await call(api, 'mark_expense_paid', {
        ...paying,
        amount,
      });

      expect(result.outcome).toBe('not_registered');
      expect(api.updateMonthExpense).not.toHaveBeenCalled();
    },
  );

  it('offers an optional integer amount in the schema', () => {
    const schema = agentTools.find((t) => t.name === 'mark_expense_paid')!
      .input_schema as any;

    expect(schema.properties.amount.type).toBe('integer');
    expect(schema.required).not.toContain('amount');
  });

  // The API answers an empty body for a month that is not the user's.
  it.each([
    ['a row of another month', 99, undefined],
    // The row is one the month would have, were it there.
    ['a month that is not there', 34, ''],
  ])('marks nothing for %s', async (_name, monthExpenseId, month) => {
    const api = owed();
    if (month !== undefined) {
      api.getMonthById.mockResolvedValue(month as never);
    }
    const result = await call(api, 'mark_expense_paid', {
      monthId: 12,
      monthExpenseId,
    });

    expect(result.outcome).toBe('not_registered');
    expect(api.updateMonthExpense).not.toHaveBeenCalled();
  });

  it('says it was not marked when the month cannot be read', async () => {
    const api = owed();
    api.getMonthById.mockRejectedValue(netError('ECONNABORTED', 'get'));
    const result = await call(api, 'mark_expense_paid', paying);

    expect(result.outcome).toBe('not_registered');
    expect(api.updateMonthExpense).not.toHaveBeenCalled();
  });

  it('says a timed-out mark may have been applied', async () => {
    const api = owed();
    api.updateMonthExpense.mockRejectedValue(netError('ECONNABORTED', 'patch'));
    const result = await call(api, 'mark_expense_paid', paying);

    expect(result.outcome).toBe('unknown');
  });

  it('reports the rows that are still unpaid', async () => {
    const api = fakeApi([
      {
        id: 1,
        expenseId: 10,
        amount: 500,
        paid: false,
        creditCard: false,
        creditCardId: null,
        expense: { name: 'Arriendo' },
      },
    ]);
    const result = await call(api, 'list_month_expenses', {
      date: '2026-12-22',
    });

    expect(result).toEqual({
      monthId: 12,
      expenses: [
        {
          monthExpenseId: 1,
          name: 'Arriendo',
          amount: 500,
          paid: false,
          creditCard: false,
          creditCardId: null,
        },
      ],
    });
  });

  it('generates the current month when listing it and it is missing', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 22, 23, 0) });
    const api = fakeApi();
    api.getMonthByDate.mockRejectedValueOnce(httpError(404));
    api.generateMonth.mockResolvedValue({});
    const result = await call(api, 'list_month_expenses', {});

    expect(api.generateMonth).toHaveBeenCalledWith(1, '2026-12-01');
    expect(result.monthId).toBe(12);
  });

  it('does not generate another month just to list it', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 22) });
    const api = fakeApi();
    api.getMonthByDate.mockRejectedValue(httpError(404));
    const result = await call(api, 'list_month_expenses', {
      date: '2027-03-01',
    });

    expect(api.generateMonth).not.toHaveBeenCalled();
    expect(result).toEqual({ monthGenerated: false, expenses: [] });
  });

  it('reports cash and consumption per card, never for the account row', async () => {
    const api = fakeApi();
    const result = await call(api, 'budget_status', { date: '2026-12-22' });

    expect(result.cash.cashLeft).toBe(1_000_000);
    expect(result.freeAmount).toBe(202_612);
    expect(result.cards.map((c: any) => c.creditCardId)).toEqual([1, 2]);
    expect(result.cards[0].consumption[0]).toMatchObject({
      year: 2027,
      month: 1,
    });
    // This month plus the two that can pay its charges, never the year.
    expect(api.getBudgetMonth.mock.calls.map((c) => c.slice(1))).toEqual([
      [2026, 12],
      [2027, 1],
      [2027, 2],
    ]);
  });

  it('marks which cards of the report are hidden, without dropping any', async () => {
    const api = fakeApi();
    api.getCreditCards.mockResolvedValue([
      { ...CARDS[0], archivedAt: '2026-03-05T00:00:00.000Z' },
      { ...CARDS[1], archivedAt: null },
    ] as any);
    const result = await call(api, 'budget_status', { date: '2026-12-22' });

    expect(result.cards.map((c: any) => [c.creditCardId, c.hidden])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it('keeps cards and accounts apart and lists the expense types', async () => {
    const result = await call(fakeApi(), 'get_cards_and_accounts', {});

    expect(result.cards.map((c: any) => c.id)).toEqual([1, 2]);
    expect(result.accounts).toEqual([{ id: 4, name: 'Ahorros Bancolombia' }]);
    expect(result.cards[0]).not.toHaveProperty('transactions');
    expect(result.expenseTypes).toEqual([{ id: 3, name: 'Alimentación' }]);
  });

  // Twice at most: what can be paid with, and all of them for the report.
  it('reads each card list once per message, across tool calls', async () => {
    const api = fakeApi();
    await run(api, [
      [toolUse('get_cards_and_accounts', {}, 'a')],
      [toolUse('register_expense', purchase({ paidWith: '1' }))],
      [toolUse('budget_status', {}, 'b')],
      [toolUse('get_cards_and_accounts', {}, 'c')],
      [toolUse('budget_status', {}, 'd')],
    ]);

    expect(api.getCreditCards.mock.calls).toEqual([
      [1, false],
      [1, true],
    ]);
  });

  it('reads the card list again for the next message', async () => {
    const api = fakeApi();
    const read = [toolUse('get_cards_and_accounts', {})];
    // An undefined turn is the model's text answer, which ends a message.
    const { agent } = makeAgent(api, [read, undefined as never, read]);
    await agent.handleMessage(1, 'hola');
    await agent.handleMessage(1, 'hola');

    expect(api.getCreditCards).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed read of the card list', async () => {
    const api = fakeApi();
    api.getCreditCards.mockRejectedValueOnce(httpError(500));
    const { results } = await run(api, [
      [toolUse('get_cards_and_accounts', {}, 'a')],
      [toolUse('get_cards_and_accounts', {}, 'b')],
    ]);

    expect(results[0].error).toBeDefined();
    expect(results[1].cards).toHaveLength(2);
  });

  it.each(['list_month_expenses', 'budget_status'])(
    'takes a null date as the current month in %s',
    async (name) => {
      jest.useFakeTimers({ now: new Date(2026, 11, 22) });
      const api = fakeApi();
      const result = await call(api, name, { date: null });

      expect(result).not.toHaveProperty('error');
      expect(api.getMonthByDate).toHaveBeenCalledWith(1, '2026-12-01');
    },
  );

  it('generates the current month for budget_status, before reading its budget', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 22) });
    const api = fakeApi();
    api.getMonthByDate.mockRejectedValueOnce(httpError(404));
    api.generateMonth.mockResolvedValue({});
    const result = await call(api, 'budget_status', {});

    expect(api.generateMonth).toHaveBeenCalledWith(1, '2026-12-01');
    expect(result.cash.cashLeft).toBe(1_000_000);
    expect(api.generateMonth.mock.invocationCallOrder[0]).toBeLessThan(
      api.getBudgetMonth.mock.invocationCallOrder[0],
    );
  });

  it('does not generate another month for budget_status', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 22) });
    const api = fakeApi();
    api.getMonthByDate.mockRejectedValue(httpError(404));
    const result = await call(api, 'budget_status', { date: '2027-03-01' });

    expect(api.generateMonth).not.toHaveBeenCalled();
    expect(result.cash).toBeNull();
  });

  it.each(['list_month_expenses', 'budget_status'])(
    'reads the month that another writer generated first in %s',
    async (name) => {
      jest.useFakeTimers({ now: new Date(2026, 11, 22) });
      const api = fakeApi();
      // Missing on the first read, there by the time it is generated: 403.
      api.getMonthByDate.mockRejectedValueOnce(httpError(404));
      const result = await call(api, name, {});

      expect(api.generateMonth).toHaveBeenCalledTimes(1);
      expect(api.getMonthByDate).toHaveBeenCalledTimes(2);
      expect(result).not.toHaveProperty('error');
      expect(result.monthId ?? result.cash.received).toBeDefined();
    },
  );

  // The API checks and then inserts, with slow work in between, and nothing in
  // the database stops a second row for the same month.
  const slowMonthApi = () => {
    const api = fakeApi();
    const read = api.getMonthByDate.getMockImplementation()!;
    let months = 0;
    api.getMonthByDate.mockImplementation(async () => {
      if (months === 0) throw httpError(404);
      return read();
    });
    api.generateMonth.mockImplementation(async () => {
      if (months > 0) throw httpError(403);
      await new Promise((resolve) => setImmediate(resolve));
      months++;
      return {};
    });
    return { api, created: () => months };
  };

  it.each([
    ['list_month_expenses', 'list_month_expenses'],
    ['budget_status', 'register_expense'],
    ['register_expense', 'list_month_expenses'],
  ])(
    'generates the month once for %s and %s at the same time',
    async (first, second) => {
      jest.useFakeTimers({
        now: new Date(2026, 11, 22),
        doNotFake: ['setImmediate'],
      });
      const { api, created } = slowMonthApi();
      const send = (name: string) =>
        call(api, name, name === 'register_expense' ? purchase() : {});
      const results = await Promise.all([send(first), send(second)]);

      expect(created()).toBe(1);
      for (const result of results) expect(result).not.toHaveProperty('error');
    },
  );
});

describe('asking where the money came from', () => {
  const ask = [
    toolUse('get_cards_and_accounts', { askingPayment: true }, 'ask'),
  ];

  const run = async (
    turns: ReturnType<typeof toolUse>[][],
    api = fakeApi(),
    options = {},
  ) => {
    const { agent } = makeAgent(api, turns, options);
    const offer = jest.fn();
    await agent.handleMessage(1, 'gasté 80 mil', offer);
    return offer;
  };

  it('hands the channel the rows it read, without reading them again', async () => {
    const api = fakeApi();
    const offer = await run([ask], api);

    expect(offer.mock.calls).toEqual([[CARDS]]);
    expect(api.getCreditCards).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the cards were read for something else', async () => {
    const offer = await run([[toolUse('get_cards_and_accounts', {})]]);
    expect(offer).not.toHaveBeenCalled();
  });

  it('offers nothing once something was saved', async () => {
    const offer = await run([
      ask,
      [toolUse('register_expense', purchase({ paidWith: 'cuenta' }))],
    ]);
    expect(offer).not.toHaveBeenCalled();
  });

  it('offers nothing when the cards could not be read', async () => {
    const api = fakeApi();
    api.getCreditCards.mockRejectedValue(netError('ECONNABORTED', 'get'));
    expect(await run([ask], api)).not.toHaveBeenCalled();
  });

  it('offers nothing when the answer never arrives', async () => {
    const { agent } = makeAgent(fakeApi(), [ask], { failAfter: true });
    const offer = jest.fn();
    await expect(agent.handleMessage(1, 'x', offer)).rejects.toThrow();
    expect(offer).not.toHaveBeenCalled();
  });

  it('offers askingPayment in the tool schema', () => {
    const tool = agentTools.find((t) => t.name === 'get_cards_and_accounts')!;
    expect(tool.input_schema.properties).toHaveProperty('askingPayment');
  });
});
