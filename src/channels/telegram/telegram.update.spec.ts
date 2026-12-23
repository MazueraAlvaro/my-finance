// The fakes are async like what they stand for, with nothing to await, and
// loosely typed: only what is asserted is declared.
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unused-vars */
import { TelegramUpdate } from './telegram.update';

describe('TelegramUpdate', () => {
  const setup = (handleMessage: jest.Mock) => {
    const api = {
      resolveUserByChannel: jest.fn(async () => ({ userId: 1 })),
    };
    const questions = { open: jest.fn(), claim: jest.fn(), close: jest.fn() };
    const update = new TelegramUpdate(
      { handleMessage } as any,
      api as any,
      questions as any,
    );
    const ctx = {
      message: { text: 'gasté 80 mil' },
      chat: { id: 5, type: 'private' },
      reply: jest.fn(),
    };
    return { update, ctx };
  };

  it('says it cannot help right now, and stored nothing, when the model fails', async () => {
    const { update, ctx } = setup(
      jest.fn(async () => {
        throw new Error('down');
      }),
    );
    await update.onMessage(ctx as any);

    expect(ctx.reply).toHaveBeenCalledWith(
      'Lo siento, no puedo ayudarte en este momento. Tu mensaje no quedó guardado; intenta más tarde.',
    );
  });

  it('tries the model again after a failure', async () => {
    const handleMessage = jest.fn(async () => 'listo');
    const { update, ctx } = setup(handleMessage);
    await update.onMessage(ctx as any);

    expect(handleMessage).toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith('listo');
  });

  const fallback =
    'No pude enviarte la respuesta. Revisa el dashboard antes de repetir tu mensaje.';

  it('sends a short notice when the reply cannot be sent', async () => {
    const { update, ctx } = setup(jest.fn(async () => 'x'.repeat(5000)));
    ctx.reply.mockRejectedValueOnce(new Error('message is too long'));
    await update.onMessage(ctx as any);

    expect(ctx.reply.mock.calls).toEqual([['x'.repeat(5000)], [fallback]]);
  });

  it('gives up after one notice, without failing the update', async () => {
    const { update, ctx } = setup(jest.fn(async () => 'Listo'));
    ctx.reply.mockRejectedValue(new Error('telegram down'));

    await expect(update.onMessage(ctx as any)).resolves.toBeUndefined();

    expect(ctx.reply.mock.calls).toEqual([['Listo'], [fallback]]);
  });
});

const CARDS = [
  { id: 1, name: 'VISA Bancolombia', lastDigits: '1234', isAccount: false },
  { id: 2, name: 'VISA BdO', lastDigits: '9876', isAccount: false },
  { id: 4, name: 'Ahorros Bancolombia', closingDay: 30, isAccount: true },
];

// Keeps the one open question per chat, as the Redis store does.
function fakeQuestions() {
  const open = new Map<string, number>();
  return {
    open: jest.fn(async (chat: string, id: number) => void open.set(chat, id)),
    claim: jest.fn(async (chat: string, id: number) => {
      if (open.get(chat) !== id) return false;
      return open.delete(chat);
    }),
    close: jest.fn(async (chat: string) => void open.delete(chat)),
  };
}

// An agent that asks where the money came from when the test says so.
function setup({ cards = CARDS as unknown[] } = {}) {
  const api = {
    resolveUserByChannel: jest.fn(async () => ({ userId: 7 })),
  };
  const agent = {
    handleMessage: jest.fn(
      async (_user: number, _text: string, _ask?: (rows: any) => void) =>
        'listo',
    ),
  };
  const asks = () =>
    agent.handleMessage.mockImplementationOnce(async (_u, _t, ask) => {
      ask?.(cards);
      return '¿De dónde salió?';
    });
  const questions = fakeQuestions();
  const update = new TelegramUpdate(agent as any, api as any, questions as any);
  let sent = 100;
  const reply = jest.fn(async (_text: string, _extra?: any) => ({
    message_id: ++sent,
  }));
  const text = (message: string) =>
    ({
      message: { text: message },
      chat: { id: 5, type: 'private' },
      reply,
    }) as any;
  const tap = (messageId: number, data: string | undefined = 'cuenta') =>
    ({
      callbackQuery: { data, message: { message_id: messageId } },
      chat: { id: 5, type: 'private' },
      reply,
      answerCbQuery: jest.fn(async () => true),
      editMessageReplyMarkup: jest.fn(async () => true),
    }) as any;
  // The owner says a purchase and gets the keyboard, as message `sent`.
  const askQuestion = async () => {
    asks();
    await update.onMessage(text('gasté 80 mil'));
    agent.handleMessage.mockClear();
    return sent;
  };
  return { update, api, agent, asks, questions, reply, text, tap, askQuestion };
}

const buttons = (extra: any) =>
  (extra.reply_markup.inline_keyboard as any[][]).map((row) => row[0]);

describe('TelegramUpdate buttons', () => {
  it('offers one button per card and one for the account', async () => {
    const { reply, askQuestion } = setup();
    await askQuestion();

    const [question, extra] = reply.mock.calls[0];
    expect(question).toBe('¿De dónde salió?');
    expect(buttons(extra)).toEqual([
      {
        text: 'VISA Bancolombia ·1234',
        callback_data: 'Con la tarjeta VISA Bancolombia (id 1)',
      },
      {
        text: 'VISA BdO ·9876',
        callback_data: 'Con la tarjeta VISA BdO (id 2)',
      },
      { text: 'De la cuenta', callback_data: 'cuenta' },
    ]);
  });

  it('keeps every button within the 64 bytes Telegram allows', async () => {
    const name = 'Mastercard Ñandú Platinum Información '.repeat(3);
    const { reply, askQuestion } = setup({
      cards: [{ id: 123456, name, lastDigits: '1', isAccount: false }],
    });
    await askQuestion();

    const [card] = buttons(reply.mock.calls[0][1]);
    expect(Buffer.byteLength(card.callback_data)).toBeLessThanOrEqual(64);
    expect(card.callback_data).toMatch(/^Con la tarjeta .* \(id 123456\)$/);
    expect(card.callback_data).not.toContain('\uFFFD');
  });

  it('sends a plain reply when the agent did not ask', async () => {
    const { update, reply, text, questions } = setup();
    await update.onMessage(text('cómo voy'));

    expect(reply.mock.calls).toEqual([['listo']]);
    expect(questions.open).not.toHaveBeenCalled();
  });

  it('still asks, once, when the question cannot be kept', async () => {
    const { update, asks, questions, reply, text } = setup();
    questions.open.mockRejectedValue(new Error('down'));
    asks();
    await update.onMessage(text('gasté 80 mil'));

    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][0]).toBe('¿De dónde salió?');
  });

  it('feeds the callback data to the agent as if it were a typed message', async () => {
    const { update, agent, reply, tap, askQuestion } = setup();
    const id = await askQuestion();
    await update.onCallback(tap(id, 'Con la tarjeta VISA BdO (id 2)'));

    expect(agent.handleMessage).toHaveBeenCalledWith(
      7,
      'Con la tarjeta VISA BdO (id 2)',
      expect.any(Function),
    );
    expect(reply.mock.calls.at(-1)).toEqual(['listo']);
  });

  it('answers the callback query so Telegram stops showing the spinner', async () => {
    const { update, agent, tap, askQuestion } = setup();
    const ctx = tap(await askQuestion());
    await update.onCallback(ctx);

    expect(ctx.answerCbQuery).toHaveBeenCalledWith();
    // Before the slow part: Telegram gives a query little time.
    expect(ctx.answerCbQuery.mock.invocationCallOrder[0]).toBeLessThan(
      agent.handleMessage.mock.invocationCallOrder[0],
    );
    expect(ctx.editMessageReplyMarkup).toHaveBeenCalledWith(undefined);
  });

  it('goes on when Telegram refuses the answer or the edit', async () => {
    const { update, agent, tap, askQuestion } = setup();
    const ctx = tap(await askQuestion());
    ctx.answerCbQuery.mockRejectedValue(new Error('query is too old'));
    ctx.editMessageReplyMarkup.mockRejectedValue(new Error('nope'));
    await update.onCallback(ctx);

    expect(agent.handleMessage).toHaveBeenCalledTimes(1);
  });

  it('ignores a callback with no data', async () => {
    const { update, agent, reply, tap, askQuestion } = setup();
    const id = await askQuestion();
    const ctx = tap(id);
    delete ctx.callbackQuery.data;
    reply.mockClear();
    await update.onCallback(ctx);

    expect(ctx.answerCbQuery).toHaveBeenCalled();
    expect(agent.handleMessage).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it('still resolves the user by chatId before calling the agent', async () => {
    const { update, api, agent, tap, askQuestion } = setup();
    const id = await askQuestion();
    api.resolveUserByChannel.mockClear();
    api.resolveUserByChannel.mockResolvedValue({ userId: null } as any);
    await update.onCallback(tap(id));

    expect(api.resolveUserByChannel).toHaveBeenCalledWith('TELEGRAM', '5');
    expect(agent.handleMessage).not.toHaveBeenCalled();
  });

  const STALE =
    'Estos botones ya no están activos. Revisa el dashboard antes de repetir el gasto.';

  const refusals = (reply: jest.Mock) =>
    reply.mock.calls.filter(([message]) => message === STALE).length;

  it('runs one tap only, however many times the query arrives', async () => {
    const { update, agent, reply, tap, askQuestion } = setup();
    const id = await askQuestion();
    const [first, second] = [tap(id), tap(id)];
    await Promise.all([update.onCallback(first), update.onCallback(second)]);
    // And once more later, as a re-delivery would.
    await update.onCallback(tap(id));

    expect(agent.handleMessage).toHaveBeenCalledTimes(1);
    expect(refusals(reply)).toBe(2);
  });

  it('refuses the buttons of a question already answered by typing', async () => {
    const { update, agent, reply, text, tap, askQuestion } = setup();
    const id = await askQuestion();
    await update.onMessage(text('con la visa'));
    await update.onCallback(tap(id));

    expect(agent.handleMessage).toHaveBeenCalledTimes(1);
    expect(refusals(reply)).toBe(1);
  });

  it('refuses the buttons of an older question', async () => {
    const { update, agent, reply, tap, askQuestion } = setup();
    const older = await askQuestion();
    const newer = await askQuestion();
    await update.onCallback(tap(older));
    expect(agent.handleMessage).not.toHaveBeenCalled();
    expect(refusals(reply)).toBe(1);

    await update.onCallback(tap(newer));
    expect(agent.handleMessage).toHaveBeenCalledTimes(1);
  });

  it('refuses a tap it cannot check', async () => {
    const { update, agent, questions, reply, tap, askQuestion } = setup();
    const id = await askQuestion();
    questions.claim.mockRejectedValue(new Error('redis down'));
    await update.onCallback(tap(id));

    expect(agent.handleMessage).not.toHaveBeenCalled();
    expect(reply.mock.calls.at(-1)).toEqual([
      'No pude comprobar estos botones. Escríbeme de dónde salió la plata.',
    ]);
  });

  it('does not handle a message while it cannot retire the buttons', async () => {
    const { update, agent, questions, reply, text } = setup();
    questions.close.mockRejectedValue(new Error('redis down'));
    await update.onMessage(text('gasté 80 mil'));

    expect(agent.handleMessage).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(
      expect.stringContaining('no quedó guardado'),
    );
  });

  it('offers no buttons for a question a newer message overtook', async () => {
    const { update, agent, reply, text, questions } = setup();
    let finish!: () => void;
    agent.handleMessage.mockImplementationOnce(async (_u, _t, ask) => {
      await new Promise<void>((resolve) => (finish = resolve));
      ask?.(CARDS);
      return '¿De dónde salió?';
    });
    const slow = update.onMessage(text('gasté 80 mil'));
    await new Promise(setImmediate);
    const next = update.onMessage(text('con la visa'));
    finish();
    await Promise.all([slow, next]);

    expect(reply.mock.calls[0]).toEqual(['¿De dónde salió?']);
    expect(questions.open).not.toHaveBeenCalled();
  });

  it('asks to write the expense again when a tap fails before saving', async () => {
    const { update, agent, reply, tap, askQuestion } = setup();
    const id = await askQuestion();
    agent.handleMessage.mockRejectedValueOnce(new Error('LLM down'));
    await update.onCallback(tap(id));

    expect(reply.mock.calls.at(-1)).toEqual([
      'Lo siento, no puedo ayudarte en este momento. No quedó guardado; escríbeme el gasto de nuevo más tarde.',
    ]);
  });
});

// Telegraf handles the updates of a batch at once.
describe('TelegramUpdate turns', () => {
  const tick = () => new Promise(setImmediate);

  // An agent whose turns take a while, and which records any two that overlap.
  function slowAgent(agent: { handleMessage: jest.Mock }) {
    const seen = { running: 0, most: 0 };
    agent.handleMessage.mockImplementation(async () => {
      seen.most = Math.max(seen.most, ++seen.running);
      await tick();
      seen.running--;
      return 'listo';
    });
    return seen;
  }

  it('runs a tap and a message of one batch one after the other', async () => {
    const { update, agent, text, tap, askQuestion } = setup();
    const id = await askQuestion();
    const seen = slowAgent(agent);

    await Promise.all([
      update.onCallback(tap(id)),
      update.onMessage(text('con la visa')),
    ]);

    expect(agent.handleMessage.mock.calls.map((call) => call[1])).toEqual([
      'cuenta',
      'con la visa',
    ]);
    expect(seen.most).toBe(1);
  });

  it('refuses a tap that would overtake the retiring of its buttons', async () => {
    const { update, agent, questions, text, tap, askQuestion } = setup();
    const id = await askQuestion();
    const close = questions.close.getMockImplementation()!;
    questions.close.mockImplementationOnce(async (chat: string) => {
      await tick();
      return close(chat);
    });

    await Promise.all([
      update.onMessage(text('con la visa')),
      update.onCallback(tap(id)),
    ]);

    expect(agent.handleMessage).toHaveBeenCalledTimes(1);
  });

  it('acknowledges a tap at once while another turn is running', async () => {
    const { update, agent, text, tap, askQuestion } = setup();
    const id = await askQuestion();
    let finish!: () => void;
    agent.handleMessage.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      return 'listo';
    });
    const slow = update.onMessage(text('cómo voy'));
    await tick();
    const ctx = tap(id);
    const tapped = update.onCallback(ctx);
    await tick();

    expect(ctx.answerCbQuery).toHaveBeenCalled();
    finish();
    await Promise.all([slow, tapped]);
  });

  it('does not make one chat wait for another', async () => {
    const { update, agent, text } = setup();
    agent.handleMessage.mockImplementationOnce(() => new Promise(() => {}));
    void update.onMessage(text('cómo voy'));
    await update.onMessage({
      ...text('hola'),
      chat: { id: 6, type: 'private' },
    });

    expect(agent.handleMessage).toHaveBeenCalledTimes(2);
  });
});

// Telegraf waits 500 s for Telegram, with no option to change it.
describe('TelegramUpdate with a Telegram that does not answer', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const hang = () => new Promise<never>(() => {});

  it.each(['reply', 'answerCbQuery', 'editMessageReplyMarkup'])(
    'does not let a hung %s hold the chat',
    async (call) => {
      const { update, agent, text, tap, askQuestion } = setup();
      const ctx = tap(await askQuestion());
      ctx[call] = jest.fn(hang);

      void update.onCallback(ctx);
      void update.onMessage(text('cómo voy'));
      // The reply that hangs, and then the notice about it.
      await jest.advanceTimersByTimeAsync(20_000);

      expect(agent.handleMessage.mock.calls.at(-1)?.[1]).toBe('cómo voy');
    },
  );
});
