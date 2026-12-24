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
function setup(
  script: unknown[],
  {
    received = 100000,
    alerted = false,
    free = 1720000,
    planTold = false,
    marked = true,
  } = {},
) {
  const lines: any[] = [];
  const rows: any[] = [];
  const api = {
    getCreditCards: jest.fn(async () => [
      { id: 2, name: 'VISA BdO', closingDay: 15, isAccount: false },
      { id: 4, name: 'Ahorros', closingDay: 30, isAccount: marked },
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
    getMonthById: jest.fn(async () => ({
      id: 12,
      month: '2026-12-01',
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
      freeAmount: free,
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
    wasPlanShortTold: jest.fn(async () => planTold),
    markPlanShortTold: jest.fn(async () => undefined),
  };
  const llm = {
    chat: jest.fn(async () => {
      const next = script.shift();
      if (!next) throw new Error('model down');
      return next;
    }),
  };
  // Kept, so that what one message marks the next one reads.
  const kept = new Map<string, any>();
  const key = (month: string, id: number) => `${month}:${id}`;
  const marks = {
    get: jest.fn(
      async (_u: number, month: string, id: number) =>
        kept.get(key(month, id)) ?? null,
    ),
    set: jest.fn(
      async (_u: number, month: string, id: number, mark: unknown) => {
        kept.set(key(month, id), mark);
      },
    ),
  };
  const agent = new AgentService(
    llm as any,
    conversation as any,
    api as any,
    marks as any,
  );
  return { agent, api, llm, rows, lines, marks, conversation, stored };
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

  it('has the model read the month again before talking about it', () => {
    const prompt = buildSystemPrompt();

    expect(prompt).toContain(
      'llama `budget_status` antes de contestar, aunque creas saber la respuesta',
    );
    expect(prompt).toContain('Nunca cites cifras de un mensaje anterior');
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
  it('states the figures itself, ahead of anything the model says', async () => {
    const { agent, stored } = setup([purchase(), say('¿Algo más?')]);

    const reply = await agent.handleMessage(7, 'gasté 80 mil');

    expect(reply).toBe(
      `${LINE}\nEs una línea nueva, de tipo Alimentación.\n` +
        'Te quedan $1.720.000 libres este mes.\n\n¿Algo más?',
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

  // An answer to something else in the message, with no question mark.
  it('sends the model text too, after the composed figures', async () => {
    const answer = 'Te falta pagar el arriendo y la luz.';
    const { agent, stored } = setup([purchase(), say(answer)]);

    const reply = await agent.handleMessage(7, '80 mercado, ¿qué me falta?');

    expect(reply.startsWith(LINE)).toBe(true);
    expect(reply.endsWith(`\n\n${answer}`)).toBe(true);
    expect(stored[1]).toEqual({ role: 'assistant', content: reply });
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
      expect.objectContaining({ id: 4, name: 'Ahorros' }),
    ]);
  });
});

describe('the cash warning', () => {
  const run = (options: {
    received?: number;
    alerted?: boolean;
    free?: number;
  }) => {
    const world = setup([purchase(), say('ok')], options);
    return { ...world, reply: world.agent.handleMessage(7, 'gasté 80 mil') };
  };

  it('warns on crossing, even if it warned earlier today, and marks it', async () => {
    const { reply, conversation } = run({ received: 50000, alerted: true });

    await expect(reply).resolves.toContain('faltan $30.000');
    expect(conversation.markAlertedToday).toHaveBeenCalledWith(7);
  });

  it('stays quiet while the money is enough, however negative the free amount', async () => {
    const { reply, conversation } = run({ received: 100000, free: -651254 });

    const text = await reply;

    expect(text).toContain('−$651.254');
    expect(text).not.toContain('⚠️');
    expect(conversation.markAlertedToday).not.toHaveBeenCalled();
  });

  it('stays quiet when it was already short and had warned today', async () => {
    const world = setup([purchase(), say('ok')], {
      received: 50000,
      alerted: true,
    });
    world.rows.push({ id: 9, expenseId: 1, amount: 60000 });

    await expect(
      world.agent.handleMessage(7, 'gasté 80 mil'),
    ).resolves.not.toContain('⚠️');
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

describe('the month as planned does not close', () => {
  const NOTICE =
    'Ojo: como está planeado, este mes no cierra: lo que sale supera a lo que entra en $651.254.';
  const PLAN =
    'Ojo: como está planeado, este mes no cierra. Es el plan del mes completo, no la plata que tienes hoy.';
  const short = { free: -651254 };
  const count = (reply: string) => reply.split('no cierra').length - 1;
  const december = { year: 2026, month: 12 };

  it('is said with the registration that first finds it, and marked', async () => {
    const { agent, conversation } = setup([purchase(), say('')], short);

    const reply = await agent.handleMessage(7, 'gasté 80 mil');

    expect(reply).toContain(PLAN);
    expect(conversation.markPlanShortTold).toHaveBeenCalledWith(7, december);
  });

  it('is not said again on a later registration', async () => {
    const { agent, conversation } = setup([purchase(), say('')], {
      ...short,
      planTold: true,
    });

    const reply = await agent.handleMessage(7, 'gasté 80 mil');

    expect(reply).not.toContain('no cierra');
    expect(conversation.markPlanShortTold).not.toHaveBeenCalled();
  });

  it('is said once for two purchases in one message', async () => {
    const { agent } = setup(
      [purchase(), purchase({ name: 'Taxi', amount: 20000 }), say('')],
      short,
    );

    expect(count(await agent.handleMessage(7, '80 y 20'))).toBe(1);
  });

  it('is not said while the month closes, or about a month that is over', async () => {
    const fine = setup([purchase(), say('')]);
    const past = setup([purchase({ date: '2026-11-30' }), say('')], short);

    for (const { agent, conversation } of [fine, past]) {
      await expect(agent.handleMessage(7, 'x')).resolves.not.toContain(
        'no cierra',
      );
      expect(conversation.markPlanShortTold).not.toHaveBeenCalled();
    }
  });

  it('is always said when the month is asked about, whatever was already said', async () => {
    const { agent, stored } = setup(
      [call('budget_status', {}), say('Vas así.')],
      { ...short, planTold: true, alerted: true },
    );

    const reply = await agent.handleMessage(7, '¿cómo va el mes?');

    expect(reply).toBe(`Vas así.\n\n${NOTICE}`);
    expect(stored[1]).toEqual({ role: 'assistant', content: reply });
  });

  it('names another month that was asked about', async () => {
    const { agent } = setup(
      [call('budget_status', { date: '2027-03-01' }), say('Así va.')],
      short,
    );

    await expect(agent.handleMessage(7, '¿y marzo?')).resolves.toContain(
      'como está planeado, marzo de 2027 no cierra',
    );
  });

  it('adds nothing to a question about a month that closes', async () => {
    const { agent } = setup([call('budget_status', {}), say('Vas bien.')]);

    await expect(agent.handleMessage(7, '¿cómo va?')).resolves.toBe(
      'Vas bien.',
    );
  });

  it('is said once when a purchase and the question come together', async () => {
    const { agent } = setup(
      [purchase(), call('budget_status', {}), say('Vas así.')],
      short,
    );

    const reply = await agent.handleMessage(7, 'gasté 80, ¿cómo voy?');

    expect(count(reply)).toBe(1);
    expect(reply).toContain('Vas así.');
    expect(reply.split('$651.254')).toHaveLength(2);
    expect(reply).toContain(PLAN);
  });

  it('is kept when the turn breaks after a write', async () => {
    const { agent, rows } = setup(
      [
        call('budget_status', {}),
        call('mark_expense_paid', { monthId: 12, monthExpenseId: 9 }),
      ],
      short,
    );
    rows.push({
      id: 9,
      expenseId: 1,
      amount: 5,
      expense: { name: 'Arriendo' },
    });

    const reply = await agent.handleMessage(7, 'x');

    expect(reply).toContain(NOTICE);
  });
});

describe('a turn that ends without the model after marking a row', () => {
  const DONE = 'Marqué «Arriendo» como pagado.';
  const CUT = 'No pude terminar el resto de tu mensaje.';
  const DOUBT =
    'No pude terminar la respuesta, pero el cambio pudo haber quedado ' +
    'guardado. Revisa el dashboard antes de enviarlo de nuevo.';
  const mark = [
    call('list_month_expenses', {}),
    call('mark_expense_paid', { monthId: 12, monthExpenseId: 9 }),
  ];
  const world = (...rest: unknown[]) => {
    const made = setup([...mark, ...rest]);
    made.rows.push({
      id: 9,
      expenseId: 1,
      amount: 5,
      expense: { name: 'Arriendo' },
    });
    return made;
  };
  const timeout = () =>
    Object.assign(new Error('timeout'), {
      code: 'ECONNABORTED',
      config: { method: 'patch' },
    });

  it('says it was marked, with no doubt, when the model says nothing', async () => {
    const { agent, stored } = world(say(''));

    const reply = await agent.handleMessage(7, 'pagué el arriendo');

    expect(reply).toBe(DONE);
    expect(stored[1]).toEqual({ role: 'assistant', content: DONE });
  });

  it('says it was marked, and that the rest was cut, when the model fails', async () => {
    const { agent } = world();

    await expect(agent.handleMessage(7, 'pagué el arriendo')).resolves.toBe(
      `${DONE}\n\n${CUT}`,
    );
  });

  it('says what did not register beside what was marked', async () => {
    const { agent } = world(purchase({ paidWith: '99' }), say(''));

    await expect(agent.handleMessage(7, 'x')).resolves.toBe(
      `El intento de registrar $80.000 en «Mercado cuenta» no se guardó.\n\n${DONE}`,
    );
  });

  it('keeps the doubt when the outcome is unknown', async () => {
    const { agent, api } = world(say(''));
    api.updateMonthExpense.mockRejectedValue(timeout());

    await expect(agent.handleMessage(7, 'x')).resolves.toBe(
      `No sé si «Arriendo» quedó como pagado. Revisa el dashboard.\n\n${DOUBT}`,
    );
  });
});

describe('a card list with no row marked as an account', () => {
  const WARNING = 'Ninguna fila está marcada como cuenta';
  const unmarked = { marked: false };
  const ask = () => [
    call('get_cards_and_accounts', { askingPayment: true }),
    say('¿Con qué pagaste?'),
  ];

  it('is told to the owner along with the buttons, and logged', async () => {
    const { agent } = setup(ask(), unmarked);
    const askPayment = jest.fn();
    const error = jest.spyOn(Logger.prototype, 'error');

    const reply = await agent.handleMessage(7, 'gasté 80 mil', askPayment);

    expect(reply.startsWith('¿Con qué pagaste?')).toBe(true);
    expect(reply).toContain(WARNING);
    expect(reply).toContain('«De la cuenta»');
    expect(askPayment).toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('isAccount'));
  });

  it('is told with a card registration', async () => {
    const { agent } = setup([purchase({ paidWith: '4' }), say('')], unmarked);

    await expect(agent.handleMessage(7, 'x')).resolves.toContain(WARNING);
  });

  it('is told when a turn ends without the model after a write', async () => {
    const { agent, rows } = setup(
      [
        call('get_cards_and_accounts', {}),
        call('mark_expense_paid', { monthId: 12, monthExpenseId: 9 }),
      ],
      unmarked,
    );
    rows.push({ id: 9, amount: 5, expense: { name: 'Arriendo' } });

    await expect(agent.handleMessage(7, 'x')).resolves.toContain(WARNING);
  });

  it('is not mentioned once a row is marked', async () => {
    const { agent } = setup(ask());

    await expect(agent.handleMessage(7, 'x')).resolves.toBe(
      '¿Con qué pagaste?',
    );
  });
});

describe('a card the owner hid', () => {
  const visible = { id: 1, name: 'VISA Bancolombia', closingDay: 31 };
  const hidden = { id: 2, name: 'VISA BdO', closingDay: 15 };

  // As the API does: the hidden card comes only when all are asked for.
  function world(script: unknown[], options = {}) {
    const made = setup(script, options);
    (made.api.getCreditCards as jest.Mock).mockImplementation(
      async (_user: number, includeArchived?: boolean) => [
        { ...visible, isAccount: false, archivedAt: null },
        ...(includeArchived
          ? [{ ...hidden, isAccount: false, archivedAt: '2026-12-01' }]
          : []),
      ],
    );
    made.api.getBudgetMonth.mockResolvedValue({
      freeAmount: 1720000,
      cardPayments: [
        { creditCardId: 2, baseline: 430000, declared: [] },
      ] as never[],
    });
    return made;
  }

  // What the tools answered in one message, in the order they were called.
  async function answers(...script: unknown[]) {
    const { agent, llm } = world([...script, say('ok')]);
    await agent.handleMessage(7, 'x');
    const [, messages] = llm.chat.mock.lastCall as unknown as [string, any[]];
    return messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((block) => block.type === 'tool_result')
      .map((block) => JSON.parse(block.content as string));
  }
  const names = (cards: Array<{ name: string }>) => cards.map((c) => c.name);

  it('el informe de presupuesto nombra una tarjeta escondida con extracto pendiente', async () => {
    const [report] = await answers(call('budget_status', {}));

    expect(names(report.cards)).toContain('VISA BdO');
    const owed = report.cards.find((card: any) => card.name === 'VISA BdO');
    expect(owed.consumption[0].figures).toEqual({
      declared: 0,
      baseline: 430000,
    });
  });

  it('el teclado de pago no ofrece la escondida', async () => {
    const askPayment = jest.fn();
    const { agent } = world([
      call('get_cards_and_accounts', { askingPayment: true }),
      say('¿Con qué pagaste?'),
    ]);

    await agent.handleMessage(7, 'gasté 80 mil', askPayment);

    expect(names(askPayment.mock.calls[0][0])).toEqual(['VISA Bancolombia']);
  });

  it('las dos lecturas no se contaminan en el mismo turno', async () => {
    const [report, offered] = await answers(
      call('budget_status', {}),
      call('get_cards_and_accounts', {}),
    );

    expect(names(report.cards)).toContain('VISA BdO');
    expect(names(offered.cards)).toEqual(['VISA Bancolombia']);
  });

  it('el informe la cuenta aunque las activas se hayan leído antes', async () => {
    const [, report] = await answers(
      call('get_cards_and_accounts', {}),
      call('budget_status', {}),
    );

    expect(names(report.cards)).toContain('VISA BdO');
  });

  it('no recibe cargos nuevos, ni después de leer el informe', async () => {
    const [, attempt] = await answers(
      call('budget_status', {}),
      purchase({ paidWith: '2' }),
    );

    expect(attempt.outcome).toBe('not_registered');
    expect(attempt.error).toContain('paidWith "2"');
  });

  it('el informe sigue avisando que ninguna fila es cuenta', async () => {
    const { agent } = world([call('budget_status', {}), say('Vas así.')]);

    await expect(agent.handleMessage(7, '¿cómo va?')).resolves.toContain(
      'Ninguna fila está marcada como cuenta',
    );
  });

  // The hidden account row is not one of the rows that get taken for cards.
  it('avisa aunque la única fila marcada como cuenta esté escondida', async () => {
    const { agent, api } = world([call('budget_status', {}), say('Vas así.')]);
    (api.getCreditCards as jest.Mock).mockImplementation(
      async (_user: number, includeArchived?: boolean) => [
        { ...visible, isAccount: false, archivedAt: null },
        ...(includeArchived
          ? [{ id: 4, name: 'Ahorros', isAccount: true, archivedAt: 'x' }]
          : []),
      ],
    );

    await expect(agent.handleMessage(7, '¿cómo va?')).resolves.toContain(
      'Ninguna fila está marcada como cuenta',
    );
  });

  // With nothing visible, the report still counts the hidden rows as cards.
  it('avisa aunque todas las filas estén escondidas y ninguna marcada', async () => {
    const { agent, api } = world([call('budget_status', {}), say('Vas así.')]);
    (api.getCreditCards as jest.Mock).mockImplementation(
      async (_user: number, includeArchived?: boolean) =>
        includeArchived
          ? [{ ...hidden, isAccount: false, archivedAt: '2026-12-01' }]
          : [],
    );

    await expect(agent.handleMessage(7, '¿cómo va?')).resolves.toContain(
      'Ninguna fila está marcada como cuenta',
    );
  });
});

describe('marking a row as paid', () => {
  const SAID = 'Listo, quedó al día.';
  const NAMED = 'Marqué «VISA BdO» como pagado';
  const timeout = () =>
    Object.assign(new Error('timeout'), {
      code: 'ECONNABORTED',
      config: { method: 'patch' },
    });
  const world = (input: Record<string, unknown>, row = {}) => {
    const made = setup([
      call('mark_expense_paid', {
        monthId: 12,
        monthExpenseId: 9,
        ...input,
      }),
      say(SAID),
    ]);
    made.rows.push({
      id: 9,
      expenseId: 1,
      amount: 4300000,
      paid: false,
      expense: { name: 'VISA BdO' },
      ...row,
    });
    return made;
  };
  const replyTo = (made: ReturnType<typeof world>) =>
    made.agent.handleMessage(7, 'x');

  it('names the row ahead of what the model says, and keeps both', async () => {
    const made = world({});

    const reply = await replyTo(made);

    expect(reply).toBe(`${NAMED}.\n\n${SAID}`);
    expect(made.stored[1]).toEqual({ role: 'assistant', content: reply });
  });

  it('names the amount it recorded, and the one it replaced', async () => {
    await expect(replyTo(world({ amount: 4800000 }))).resolves.toBe(
      `${NAMED} por $4.800.000 (antes $4.300.000).\n\n${SAID}`,
    );
  });

  it('gives no earlier amount when it is the same', async () => {
    await expect(replyTo(world({ amount: 4300000 }))).resolves.toBe(
      `${NAMED} por $4.300.000.\n\n${SAID}`,
    );
  });

  // The bot's cash lines are born paid and add up purchases.
  it('shows the total it replaced in a row already paid', async () => {
    const made = world({ amount: 80000 }, { amount: 500000, paid: true });

    await expect(replyTo(made)).resolves.toContain(
      'por $80.000 (antes $500.000).',
    );
  });

  it('shows it also when the write may not have landed', async () => {
    const made = world({ amount: 80000 }, { amount: 500000, paid: true });
    made.api.updateMonthExpense.mockRejectedValue(timeout());

    await expect(replyTo(made)).resolves.toBe(
      'No sé si «VISA BdO» quedó como pagado por $80.000 (antes $500.000). ' +
        `Revisa el dashboard.\n\n${SAID}`,
    );
  });

  it('says it was not marked, whatever the model says', async () => {
    const made = world({});
    made.api.updateMonthExpense.mockRejectedValue(
      Object.assign(new Error('bad'), { response: { status: 400 } }),
    );

    await expect(replyTo(made)).resolves.toBe(
      `No pude marcar «VISA BdO» como pagado.\n\n${SAID}`,
    );
  });

  it.each([
    [
      'not saved',
      '99',
      'El intento de registrar $80.000 en «Mercado cuenta» no se guardó.',
    ],
    ['in doubt', 'cuenta', 'puede haber quedado guardado'],
  ])(
    'says a registration was %s, whatever the model says',
    async (_name, paidWith, line) => {
      const { agent, api, stored } = setup([purchase({ paidWith }), say(SAID)]);
      api.updateMonthExpense.mockRejectedValue(timeout());

      const reply = await agent.handleMessage(7, 'x');

      expect(reply).toContain(line);
      expect(reply.endsWith(`\n\n${SAID}`)).toBe(true);
      expect(stored[1]).toEqual({ role: 'assistant', content: reply });
    },
  );
});

describe('a purchase on a line after its row was marked paid', () => {
  // A line of the bot with a row the API seeded and nothing wrote yet.
  const world = (input: Record<string, unknown>) => {
    const made = setup([
      call('mark_expense_paid', {
        monthId: 12,
        monthExpenseId: 9,
        ...input,
      }),
      say(''),
      purchase(),
      say(''),
    ]);
    made.lines.push({
      id: 1,
      name: 'Mercado cuenta',
      description: 'Registrado desde Telegram',
    });
    made.rows.push({ id: 9, expenseId: 1, amount: 500000, paid: false });
    return made;
  };
  const failing = (made: ReturnType<typeof world>, landed: boolean) => {
    const write = made.api.updateMonthExpense.getMockImplementation()!;
    made.api.updateMonthExpense.mockImplementationOnce(async (...args) => {
      if (landed) await write(...args);
      throw Object.assign(new Error('timeout'), {
        code: 'ECONNABORTED',
        config: { method: 'patch' },
      });
    });
  };
  const both = async (made: ReturnType<typeof world>) => {
    await made.agent.handleMessage(7, 'pagué');
    await made.agent.handleMessage(7, 'gasté 80 mil');
    return made.rows[0].amount;
  };

  it('adds to the amount the owner stated', async () => {
    await expect(both(world({ amount: 400000 }))).resolves.toBe(480000);
  });

  it('adds to a row he marked without giving an amount', async () => {
    await expect(both(world({}))).resolves.toBe(580000);
  });

  it('adds to it when the mark landed but was not confirmed', async () => {
    const made = world({ amount: 400000 });
    failing(made, true);

    await expect(both(made)).resolves.toBe(480000);
  });

  it('replaces the seed when the mark never landed', async () => {
    const made = world({ amount: 400000 });
    failing(made, false);

    await expect(both(made)).resolves.toBe(80000);
  });

  // Its first write landed and only the last mark was lost: that is spending.
  it('never takes written spending back for a seed', async () => {
    const made = world({ amount: 400000 });
    await made.marks.set(7, '2026-12-01', 1, 0);
    failing(made, false);

    await expect(both(made)).resolves.toBe(580000);
  });

  it('marks nothing when the mark cannot be read', async () => {
    const made = world({ amount: 400000 });
    made.marks.get.mockRejectedValueOnce(new Error('redis down'));

    const reply = await made.agent.handleMessage(7, 'pagué');

    expect(reply).toContain('No pude marcar');
    expect(made.api.updateMonthExpense).not.toHaveBeenCalled();
  });
});

describe('the log of a turn', () => {
  let log: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  const lines = () => log.mock.calls.map(([line]) => String(line));
  const ask = async (script: unknown[], options = {}) => {
    const { agent } = setup(script, options);
    await agent.handleMessage(7, 'secreto').catch(() => undefined);
    return lines();
  };

  it('shows an amount answered without reading the month', async () => {
    expect(await ask([say('Te quedan $1.000.')])).toEqual([
      'Turn: tools=none budget_status=no shortNotice=no amountInReply=yes',
    ]);
  });

  it('shows that the month was read and the notice given', async () => {
    expect(
      await ask([call('budget_status', {}), say('Vas así.')], {
        free: -651254,
      }),
    ).toEqual([
      'Turn: tools=budget_status budget_status=ok shortNotice=yes amountInReply=yes',
    ]);
  });

  it('counts the notice given with a registration', async () => {
    const [line] = await ask([purchase(), say('')], { free: -651254 });

    expect(line).toContain('budget_status=no shortNotice=yes');
  });

  it('shows a month that could not be read', async () => {
    const { agent, api } = setup([call('budget_status', {}), say('No sé.')]);
    api.getBudgetMonth.mockRejectedValue(new Error('down'));

    await agent.handleMessage(7, 'x');

    expect(lines()[0]).toContain('budget_status=failed shortNotice=no');
  });

  it('is written when the turn fails, and never holds what was typed', async () => {
    const written = await ask([]);

    expect(written).toEqual([
      'Turn: tools=none budget_status=no shortNotice=no amountInReply=no',
    ]);
    expect(written.join()).not.toContain('secreto');
  });
});
