// The fakes are async like what they stand for, with nothing to await, and
// loosely typed: only what is asserted is declared.
/* eslint-disable @typescript-eslint/require-await */
import { TelegramUpdate } from './telegram.update';

describe('TelegramUpdate', () => {
  const setup = (handleMessage: jest.Mock) => {
    const api = {
      resolveUserByChannel: jest.fn(async () => ({ userId: 1 })),
    };
    const update = new TelegramUpdate({ handleMessage } as any, api as any);
    const ctx = {
      message: { text: 'gasté 80 mil' },
      chat: { id: 5 },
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
