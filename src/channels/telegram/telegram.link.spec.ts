// The fakes are async like what they stand for, with nothing to await, and
// loosely typed: only what is asserted is declared.
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';
import { TelegramUpdate } from './telegram.update';

const BAD_CODE = 'Ese código no sirve, genera otro en la app.';
const UNREACHABLE =
  'No pude comunicarme con el servidor, así que no pude comprobar tu código. El problema no es el código: intenta de nuevo en unos minutos y, si ya venció, genera otro.';
const LINK_FAILED =
  'No pude vincular este chat por una falla del servicio. El problema no es el código: intenta más tarde.';
const ELSEWHERE =
  'Este chat ya está conectado a otra cuenta. Para usarlo con la tuya, desde esa otra cuenta tienen que desconectarlo en Ajustes.';
const ALREADY =
  'Tu cuenta ya tiene otro chat de Telegram conectado. Desconéctalo primero en Ajustes y vuelve a intentarlo.';
const LINKED =
  'Listo, este chat quedó conectado a la cuenta de ana@example.com. Si esa no es tu cuenta, no registres gastos aquí y pide que desconecten este chat.';
const WELCOME = 'Bienvenido al Mis Finanzas Bot! ¿En qué puedo ayudarte hoy?';
const START_FAILED =
  'Lo siento, no puedo ayudarte en este momento. Intenta más tarde.';

// As axios reports an answer from the API: these bodies carry no statusCode.
const rejected = (status: number, data: unknown) =>
  Object.assign(new Error(`status ${status}`), { response: { status, data } });
const invalid = () =>
  rejected(400, {
    reason: 'INVALID_LINK_CODE',
    message: 'Invalid or expired code',
  });
const down = () => new Error('connect ECONNREFUSED');

function setup({ userId = null as number | null } = {}) {
  const api = {
    resolveUserByChannel: jest.fn(async () => ({ userId })),
    redeemLinkToken: jest.fn(async () => ({
      userId: 7,
      account: 'ana@example.com',
    })),
  };
  const agent = { handleMessage: jest.fn(async () => 'listo') };
  const questions = { open: jest.fn(), claim: jest.fn(), close: jest.fn() };
  const update = new TelegramUpdate(agent as any, api as any, questions as any);
  const reply = jest.fn(async () => ({ message_id: 1 }));
  const chat = { id: 5, type: 'private' };
  const command = (payload: string, type = 'private') =>
    ({ payload, chat: { ...chat, type }, reply }) as any;
  const text = (message: string, type = 'private') =>
    ({ message: { text: message }, chat: { ...chat, type }, reply }) as any;
  return { update, api, agent, questions, reply, command, text };
}

describe.each(['onStart', 'onLink'] as const)('%s with a code', (handler) => {
  it('redeems it for the chat the bot sees', async () => {
    const { update, api, command } = setup();
    await update[handler](command('4829137KDP'));

    expect(api.redeemLinkToken).toHaveBeenCalledWith(
      'TELEGRAM',
      '5',
      '4829137KDP',
    );
  });

  it('names the account the chat was linked to', async () => {
    const { update, reply, command } = setup();
    await update[handler](command('abcde-fghjk'));

    expect(reply.mock.calls).toEqual([[LINKED]]);
  });

  it('asks for another code when the API rejects it', async () => {
    const { update, api, reply, command } = setup();
    api.redeemLinkToken.mockRejectedValue(invalid());
    await update[handler](command('ABCDE-FGHJK'));

    expect(reply.mock.calls).toEqual([[BAD_CODE]]);
  });
});

describe('TelegramUpdate linking', () => {
  it('reads a typed code the same way, however it was grouped', async () => {
    const { update, api, command } = setup();
    await update.onLink(command(' 48291-37kdp '));

    expect(api.redeemLinkToken).toHaveBeenCalledWith(
      'TELEGRAM',
      '5',
      '48291-37kdp',
    );
  });

  it.each([
    ['CHAT_LINKED_ELSEWHERE', ELSEWHERE],
    ['ACCOUNT_ALREADY_LINKED', ALREADY],
  ])('explains %s', async (reason, expected) => {
    const { update, api, reply, command } = setup();
    api.redeemLinkToken.mockRejectedValue(
      rejected(409, { reason, message: 'English prose' }),
    );
    await update.onStart(command('ABCDEFGHJK'));

    expect(reply.mock.calls).toEqual([[expected]]);
  });

  // Another code would not fix any of these, so none of them blames it.
  it.each([
    ['a validation error', 400, { statusCode: 400, message: ['English'] }],
    ['a refused service key', 401, { statusCode: 401, message: 'English' }],
    ['a missing route', 404, { statusCode: 404, message: 'Cannot POST' }],
    ['a reason it does not know', 409, { reason: 'NEW', message: 'English' }],
  ])(
    'does not blame the code for %s, and logs an error',
    async (_name, status, data) => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const { update, api, reply, command } = setup();
      api.redeemLinkToken.mockRejectedValue(rejected(status, data));
      await update.onStart(command('ABCDEFGHJK'));

      expect(reply.mock.calls).toEqual([[LINK_FAILED]]);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(`status ${status}`),
      );
      error.mockRestore();
    },
  );

  it('keeps quiet about such a failure when the payload is not a code', async () => {
    const { update, api, reply, command } = setup();
    api.redeemLinkToken.mockRejectedValue(rejected(401, {}));
    await update.onStart(command('promo'));

    expect(api.redeemLinkToken).toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it.each([
    ['is not there', down()],
    ['answers 502', rejected(502, '<html>Bad Gateway</html>')],
  ])(
    'says the server failed, not the code, when the API %s',
    async (_name, error) => {
      const { update, api, reply, command } = setup();
      api.redeemLinkToken.mockRejectedValue(error);
      await update.onStart(command('ABCDEFGHJK'));

      expect(reply.mock.calls).toEqual([[UNREACHABLE]]);
    },
  );

  it('says nothing about a payload that is not a code', async () => {
    const { update, api, reply, command } = setup();
    api.redeemLinkToken.mockRejectedValue(invalid());
    await update.onStart(command('promo'));

    expect(api.redeemLinkToken).toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  // Nine characters, or a zero for an O: silence would look like a dead bot.
  it.each(['ABCDEFGHJ', 'ABCDE-FGH0K'])(
    'tells a linked chat that /vincular %s does not work',
    async (code) => {
      const { update, api, reply, command } = setup({ userId: 7 });
      api.redeemLinkToken.mockRejectedValue(invalid());
      await update.onLink(command(code));

      expect(reply.mock.calls).toEqual([[BAD_CODE]]);
    },
  );

  it('redeems a bare code sent by an unlinked chat', async () => {
    const { update, api, agent, reply, text } = setup();
    await update.onMessage(text('abcde-fghjk'));

    expect(api.redeemLinkToken).toHaveBeenCalledWith(
      'TELEGRAM',
      '5',
      'abcde-fghjk',
    );
    expect(reply.mock.calls).toEqual([[LINKED]]);
    expect(agent.handleMessage).not.toHaveBeenCalled();
  });

  it('answers a bare code that does not work', async () => {
    const { update, api, reply, text } = setup();
    api.redeemLinkToken.mockRejectedValue(invalid());
    await update.onMessage(text('ABCDEFGHJK'));

    expect(reply.mock.calls).toEqual([[BAD_CODE]]);
  });

  // Ten letters without I or O can be an ordinary word.
  it('leaves code-shaped text from a linked chat to the agent', async () => {
    const { update, api, agent, text } = setup({ userId: 7 });
    await update.onMessage(text('restaurant'));

    expect(api.redeemLinkToken).not.toHaveBeenCalled();
    expect(agent.handleMessage).toHaveBeenCalled();
  });
});

describe('TelegramUpdate with an unlinked chat', () => {
  it.each(['Hola', 'gasté 80 mil', '/help'])(
    'does not answer %j',
    async (message) => {
      const { update, api, reply, text } = setup();
      await update.onMessage(text(message));

      expect(reply).not.toHaveBeenCalled();
      expect(api.redeemLinkToken).not.toHaveBeenCalled();
    },
  );

  it.each(['onStart', 'onLink'] as const)(
    'does not answer %s without a code',
    async (handler) => {
      const { update, api, reply, command } = setup();
      await update[handler](command(''));

      expect(reply).not.toHaveBeenCalled();
      expect(api.redeemLinkToken).not.toHaveBeenCalled();
    },
  );

  it('says it could not help when it cannot tell whether the chat is linked', async () => {
    const { update, api, reply, text } = setup();
    api.resolveUserByChannel.mockRejectedValue(down());
    await update.onMessage(text('gasté 80 mil'));

    expect(reply.mock.calls).toEqual([
      [
        'Lo siento, no puedo ayudarte en este momento. Tu mensaje no quedó guardado; intenta más tarde.',
      ],
    ]);
  });

  it('says so too for a bare /start', async () => {
    const { update, api, reply, command } = setup();
    api.resolveUserByChannel.mockRejectedValue(down());
    await update.onStart(command(''));

    expect(reply.mock.calls).toEqual([[START_FAILED]]);
  });

  it('welcomes a linked chat on a bare /start', async () => {
    const { update, reply, command } = setup({ userId: 7 });
    await update.onStart(command(''));

    expect(reply.mock.calls).toEqual([[WELCOME]]);
  });
});

describe.each(['group', 'supergroup'])('TelegramUpdate in a %s', (type) => {
  it('does not answer, redeem or look the chat up', async () => {
    const { update, api, agent, questions, reply, command, text } = setup({
      userId: 7,
    });
    await update.onStart(command('ABCDEFGHJK', type));
    await update.onStart(command('', type));
    await update.onLink(command('ABCDEFGHJK', type));
    await update.onMessage(text('ABCDEFGHJK', type));
    await update.onMessage(text('gasté 80 mil', type));

    expect(reply).not.toHaveBeenCalled();
    expect(api.redeemLinkToken).not.toHaveBeenCalled();
    expect(api.resolveUserByChannel).not.toHaveBeenCalled();
    expect(agent.handleMessage).not.toHaveBeenCalled();
    expect(questions.close).not.toHaveBeenCalled();
  });
});
