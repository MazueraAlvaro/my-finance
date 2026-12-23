import { buildReply, Registration, ReplyFigures } from './reply';

const TODAY = new Date(2026, 11, 22, 21, 30);

const registration = (over: Partial<Registration> = {}): Registration => ({
  monthExpenseId: 500,
  expenseId: 77,
  lineName: 'Mercado cuenta',
  createdLine: false,
  newMonthTotal: 80000,
  amount: 80000,
  date: '2026-12-22',
  paidWith: 'cuenta',
  ...over,
});

const card = (over: Partial<Registration> = {}) =>
  registration({
    lineName: 'Mercado VISA BdO',
    paidWith: 'VISA BdO',
    ...over,
  });

const figures = (over: Partial<ReplyFigures> = {}): ReplyFigures => ({
  freeAmount: 1720000,
  cashBefore: 500000,
  cashAfter: 420000,
  statement: null,
  consumption: [],
  alert: false,
  planShort: false,
  ...over,
});

const january = {
  year: 2027,
  month: 1,
  figures: { declared: 1280000, baseline: 4300000 },
};
const february = {
  year: 2027,
  month: 2,
  figures: { declared: 80000, baseline: 3900000 },
};

const exact = figures({
  statement: { kind: 'exact', year: 2027, month: 2 },
  consumption: [{ ...february, figures: january.figures }],
});

const range = figures({
  statement: {
    kind: 'range',
    first: { year: 2027, month: 1 },
    second: { year: 2027, month: 2 },
  },
  consumption: [january, february],
});

const reply = (r: Registration, f: ReplyFigures | null) =>
  buildReply(r, f, TODAY);

describe('buildReply', () => {
  it('always states the amount that was written', () => {
    for (const text of [
      reply(registration(), figures()),
      reply(card(), exact),
      reply(card(), range),
      reply(card(), null),
    ]) {
      expect(text).toContain('$80.000');
    }
  });

  it('reports the free amount and no statement for an account purchase', () => {
    expect(reply(registration(), figures())).toBe(
      'Listo: $80.000 de la cuenta, hoy, en la línea «Mercado cuenta».\n' +
        'Te quedan $1.720.000 libres este mes.',
    );
  });

  it('states a negative free amount without saying it is left over', () => {
    const text = reply(registration(), figures({ freeAmount: -651254 }));

    expect(text).toContain('Lo libre de este mes queda en −$651.254.');
    expect(text).not.toContain('Te quedan');
  });

  it('says this month does not change for a card purchase', () => {
    const text = reply(card(), exact);

    expect(text).toContain('Tu caja de este mes no cambia');
    expect(text).not.toContain('libres');
  });

  it('reports consumption against the baseline for a card purchase', () => {
    expect(reply(card(), exact)).toContain(
      'Llevas $1.280.000 declarados en la VISA BdO, de los ~$4.300.000 que sueles pagar.',
    );
  });

  it('names the statement month for an exact statement', () => {
    expect(reply(card(), exact)).toBe(
      'Listo: $80.000 a la VISA BdO, hoy, en la línea «Mercado VISA BdO».\n' +
        'Tu caja de este mes no cambia: esto se paga en el extracto de febrero.\n' +
        'Llevas $1.280.000 declarados en la VISA BdO, de los ~$4.300.000 que sueles pagar.',
    );
  });

  it('says both months for a range', () => {
    expect(reply(card(), range)).toBe(
      'Listo: $80.000 a la VISA BdO, hoy, en la línea «Mercado VISA BdO».\n' +
        'Tu caja de este mes no cambia: esto se paga en el extracto de enero o febrero, según el corte.\n' +
        'En el extracto de enero llevas $1.280.000 declarados en la VISA BdO, de los ~$4.300.000 que sueles pagar.\n' +
        'En el extracto de febrero llevas $80.000 declarados en la VISA BdO, de los ~$3.900.000 que sueles pagar.',
    );
  });

  it('never compares against a baseline of zero', () => {
    const text = reply(card(), {
      ...exact,
      consumption: [{ ...february, figures: { declared: 80000, baseline: 0 } }],
    });

    expect(text).toContain(
      'Llevas $80.000 declarados en la VISA BdO; no tengo un histórico con qué compararlo.',
    );
    expect(text).not.toContain('sueles');
  });

  it('says there are no figures instead of reading null as zero', () => {
    const text = reply(card(), {
      ...range,
      consumption: [january, { ...february, figures: null }],
    });

    expect(text).toContain(
      'No tengo cifras de la VISA BdO para el extracto de febrero.',
    );
    expect(text).not.toContain('$0');
  });

  it('says the line is new when one was created', () => {
    expect(
      reply(
        registration({ createdLine: true, expenseTypeName: 'Alimentación' }),
        figures(),
      ),
    ).toContain('Es una línea nueva, de tipo Alimentación.');
    expect(reply(registration({ createdLine: true }), figures())).toContain(
      'Es una línea nueva.',
    );
    expect(reply(registration(), figures())).not.toContain('línea nueva');
  });

  it('says the date it wrote and names the month it moved', () => {
    expect(reply(registration({ date: '2026-12-21' }), figures())).toContain(
      ', ayer, ',
    );
    const past = reply(registration({ date: '2026-11-30' }), figures());
    expect(past).toContain(', el 30 de noviembre, ');
    expect(past).toContain('Te quedan $1.720.000 libres en noviembre.');
    expect(reply(card({ date: '2025-12-22' }), exact)).toContain(
      'el 22 de diciembre de 2025',
    );
  });

  it('says it was registered when the figures could not be read', () => {
    expect(reply(card(), null)).toBe(
      'Listo: $80.000 a la VISA BdO, hoy, en la línea «Mercado VISA BdO».\n' +
        'Quedó registrado, pero no pude leer las cifras. No lo envíes de nuevo.',
    );
  });

  it('appends the alert when the registration crosses the line', () => {
    const text = reply(
      registration(),
      figures({ cashBefore: 30000, cashAfter: -50000, alert: true }),
    );

    expect(text.split('\n').at(-1)).toBe(
      '⚠️ Con lo recibido este mes ya no alcanza para lo que hay que pagar de la cuenta: faltan $50.000.',
    );
  });

  it('says the month as planned does not close, when told to', () => {
    const notice =
      'Ojo: como está planeado, este mes no cierra: lo que sale supera a lo que entra en $651.254.';

    expect(
      reply(card(), { ...exact, freeAmount: -651254, planShort: true }),
    ).toContain(notice);
    expect(
      reply(card(), { ...exact, freeAmount: -651254, planShort: false }),
    ).not.toContain('no cierra');
  });

  // Whether it is due is decided before: see agent.service.
  it('appends no warning without the alert flag, however short the cash is', () => {
    const text = reply(
      registration(),
      figures({ cashAfter: -110000, alert: false }),
    );

    expect(text).not.toContain('⚠️');
  });

  it('does not repeat the figure the account line has just given', () => {
    expect(
      reply(registration(), figures({ freeAmount: -651254, planShort: true })),
    ).toBe(
      'Listo: $80.000 de la cuenta, hoy, en la línea «Mercado cuenta».\n' +
        'Lo libre de este mes queda en −$651.254.\n' +
        'Ojo: como está planeado, este mes no cierra. Es el plan del mes completo, no la plata que tienes hoy.',
    );
  });
});
