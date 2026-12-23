// The fakes are async like what they stand for, with nothing to await, and
// loosely typed: only what is asserted is declared.
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';
import { AgentService, buildSystemPrompt } from './agent.service';
import { agentTools } from './agent.tools';
import { firstOfMonth } from './expense-writer';

const iso = (date: Date) =>
  `${firstOfMonth(date).slice(0, 8)}${String(date.getDate()).padStart(2, '0')}`;

const NOW = new Date(2026, 11, 22, 12, 0);

let nextId = 0;
const call = (name: string, input: Record<string, unknown>) => ({
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id: `t${nextId++}`, name, input }],
});
const say = (text: string) => ({
  stop_reason: 'end_turn',
  content: [{ type: 'text', text }],
});
const purchase = (over: Record<string, unknown> = {}) =>
  call('register_expense', {
    name: 'Mercado cuenta',
    amount: 80000,
    date: iso(NOW),
    paidWith: 'cuenta',
    expenseTypeId: 3,
    ...over,
  });

// A month with `received` in and whatever the bot writes paid out of it.
function setup(script: unknown[], { received = 100000, alerted = false } = {}) {
  const lines: any[] = [];
  const rows: any[] = [];
  const api = {
    getCreditCards: jest.fn(async () => [
      { id: 2, name: 'VISA BdO', closingDay: 15, isAccount: false },
    ]),
    getExpenseTypes: jest.fn(async () => [{ id: 3, name: 'Alimentación' }]),
    getExpenses: jest.fn(async () => lines),
    generateMonth: jest.fn(async () => {
      throw Object.assign(new Error('exists'), { response: { status: 403 } });
    }),
    getMonthByDate: jest.fn(async () => ({
      id: 12,
      monthIncomes: [{ amount: received, received: true }],
      monthExpenses: rows.map((row) => ({ ...row })),
    })),
    createExpense: jest.fn(async (_user: number, body: any) => {
      const line = { id: 70 + lines.length, ...body };
      lines.push(line);
      return line;
    }),
    addExpenseToMonth: jest.fn(async (_u: number, _m: number, id: number) => {
      rows.push({ id: 500 + rows.length, expenseId: id, amount: 0 });
    }),
    updateMonthExpense: jest.fn(
      async (_u: number, _m: number, id: number, body: any) => {
        Object.assign(
          rows.find((row) => row.id === id),
          body,
        );
      },
    ),
    updateExpense: jest.fn(async () => ({})),
    getBudgetMonth: jest.fn(async () => ({
      freeAmount: 1720000,
      cardPayments: [],
    })),
  };
  const stored: any[] = [];
  const conversation = {
    getHistory: jest.fn(async () => []),
    addMessages: jest.fn(async (_u: string, messages: any[]) => {
      stored.push(...messages);
    }),
    wasAlertedToday: jest.fn(async () => alerted),
    markAlertedToday: jest.fn(async () => undefined),
  };
  const llm = {
    chat: jest.fn(async () => {
      const next = script.shift();
      if (!next) throw new Error('model down');
      return next;
    }),
  };
  const marks = { get: jest.fn(async () => null), set: jest.fn() };
  const agent = new AgentService(
    llm as any,
    conversation as any,
    api as any,
    marks as any,
  );
  return { agent, api, rows, conversation, stored };
}

const LINE = 'Listo: $80.000 de la cuenta, hoy, en la línea «Mercado cuenta».';

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: NOW });
  jest.spyOn(Logger.prototype, 'error').mockImplementation();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the system prompt', () => {
  it('names every tool it exposes and none that it does not', () => {
    const named = buildSystemPrompt().match(/\b[a-z]+(?:_[a-z]+)+\b/g);

    expect([...new Set(named)].sort()).toEqual(
      agentTools.map((tool) => tool.name).sort(),
    );
    expect(buildSystemPrompt()).not.toMatch(/transacc|notificaci|SMS/i);
  });

  it('tells the model how to raise the keyboard and read a tap', () => {
    const prompt = buildSystemPrompt();

    expect(prompt).toContain('askingPayment: true');
    expect(prompt).toContain('"cuenta"');
    expect(prompt).toContain('(id 3)');
  });

  // Run under a zone behind UTC and one ahead: each catches one side.
  it('dates today from local components', () => {
    for (const [now, day] of [
      [new Date(2026, 11, 31, 23, 30), '2026-12-31'],
      [new Date(2027, 0, 1, 0, 30), '2027-01-01'],
    ] as const) {
      jest.setSystemTime(now);
      expect(buildSystemPrompt()).toContain(`Hoy es ${day}.`);
    }
  });
});

describe('the reply to a registration', () => {
  it('is composed by the code, not taken from the model', async () => {
    const { agent, stored } = setup([purchase(), say('¡Anotado en febrero!')]);

    const reply = await agent.handleMessage(7, 'gasté 80 mil');

    expect(reply).toBe(
      `${LINE}\nEs una línea nueva, de tipo Alimentación.\n` +
        'Te quedan $1.720.000 libres este mes.',
    );
    expect(stored).toEqual([
      { role: 'user', content: 'gasté 80 mil' },
      { role: 'assistant', content: reply },
    ]);
  });

  it('still says what was written when the model then fails', async () => {
    const { agent } = setup([purchase()]);

    const reply = await agent.handleMessage(7, 'gasté 80 mil');

    expect(reply).toContain(LINE);
    expect(reply).toContain(
      'No pude terminar el resto de tu mensaje. Revisa el dashboard antes de repetirlo.',
    );
  });

  it('keeps only the question the model still has', async () => {
    const { agent } = setup([
      purchase(),
      say('Anotado en febrero. ¿Y el taxi, con qué lo pagaste?'),
    ]);

    const reply = await agent.handleMessage(7, '80 mercado y 20 taxi');

    expect(reply).toContain('\n\n¿Y el taxi, con qué lo pagaste?');
    expect(reply).not.toContain('febrero');
  });

  it('says so when another expense of the message was not saved', async () => {
    const { agent } = setup([
      purchase(),
      purchase({ name: 'Taxi', amount: 20000, paidWith: '99' }),
      say('Listo los dos.'),
    ]);

    const reply = await agent.handleMessage(7, '80 mercado y 20 taxi');

    expect(reply).toContain(
      'El intento de registrar $20.000 en «Taxi» no se guardó.',
    );
    expect(reply).not.toContain('Listo los dos');
  });

  it('says when another expense may or may not have been saved', async () => {
    const { agent, api } = setup([
      purchase(),
      purchase({ name: 'Taxi', amount: 20000 }),
      say('ok'),
    ]);
    const write = api.updateMonthExpense.getMockImplementation()!;
    api.updateMonthExpense.mockImplementation(async (u, m, id, body) => {
      if (body.amount === 20000) {
        throw Object.assign(new Error('timeout'), {
          code: 'ECONNABORTED',
          config: { method: 'patch' },
        });
      }
      return write(u, m, id, body);
    });

    const reply = await agent.handleMessage(7, '80 mercado y 20 taxi');

    expect(reply).toContain(
      'El registro de $20.000 en «Taxi» puede haber quedado guardado.',
    );
  });

  it('sends the owner to ask again how the month goes', async () => {
    const { agent } = setup([
      purchase(),
      call('budget_status', {}),
      say('Vas bien, te sobra un millón.'),
    ]);

    const reply = await agent.handleMessage(7, 'gasté 80, ¿cómo voy?');

    expect(reply).toContain('Para ver cómo va el mes, pregúntamelo aparte.');
    expect(reply).not.toContain('millón');
  });

  it('says nothing of a failed attempt that was then retried', async () => {
    const { agent } = setup([
      purchase({ paidWith: '99' }),
      purchase(),
      say('ok'),
    ]);

    const reply = await agent.handleMessage(7, 'gasté 80 mil');

    expect(reply).not.toContain('no se guardó');
  });

  it('says a row was marked as paid, by name', async () => {
    const { agent, rows } = setup([
      purchase(),
      call('list_month_expenses', {}),
      call('mark_expense_paid', { monthId: 12, monthExpenseId: 9 }),
      say('ok'),
    ]);
    rows.push({
      id: 9,
      expenseId: 1,
      amount: 5,
      expense: { name: 'Arriendo' },
    });

    const reply = await agent.handleMessage(7, '80 mercado, pagué arriendo');

    expect(reply).toContain('Marqué «Arriendo» como pagado.');
  });

  it('passes the card rows to the channel when asking', async () => {
    const { agent } = setup([
      call('get_cards_and_accounts', { askingPayment: true }),
      say('¿Con qué pagaste?'),
    ]);
    const askPayment = jest.fn();

    await agent.handleMessage(7, 'gasté 80 mil', askPayment);

    expect(askPayment).toHaveBeenCalledWith([
      expect.objectContaining({ id: 2, name: 'VISA BdO' }),
    ]);
  });
});

describe('the cash warning', () => {
  const run = (options: { received?: number; alerted?: boolean }) => {
    const world = setup([purchase(), say('ok')], options);
    return { ...world, reply: world.agent.handleMessage(7, 'gasté 80 mil') };
  };

  it('warns on crossing, even if it warned earlier today, and marks it', async () => {
    const { reply, conversation } = run({ received: 50000, alerted: true });

    await expect(reply).resolves.toContain('faltan $30.000');
    expect(conversation.markAlertedToday).toHaveBeenCalledWith(7);
  });

  it('stays quiet while the money is enough, however negative the free amount', async () => {
    const { reply, conversation, api } = run({ received: 100000 });
    api.getBudgetMonth.mockResolvedValue({
      freeAmount: -651254,
      cardPayments: [],
    });

    await expect(reply).resolves.not.toContain('⚠️');
    expect(conversation.markAlertedToday).not.toHaveBeenCalled();
  });

  // The month is read before the write, so a failed read there hides whether
  // this purchase is the one that crossed.
  it('keeps to once a day when the month could not be read before', async () => {
    for (const [alerted, warned] of [
      [true, false],
      [false, true],
    ]) {
      const world = setup([purchase(), say('ok')], {
        received: 50000,
        alerted,
      });
      world.api.getMonthByDate.mockRejectedValueOnce(new Error('timeout'));

      const reply = await world.agent.handleMessage(7, 'gasté 80 mil');

      expect(reply.includes('⚠️')).toBe(warned);
    }
  });

  it('does not warn about a month that is over', async () => {
    const { agent } = setup([purchase({ date: '2026-11-30' }), say('ok')], {
      received: 0,
    });

    await expect(agent.handleMessage(7, 'ayer 80')).resolves.not.toContain(
      '⚠️',
    );
  });
});
