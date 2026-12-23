// The bot as nestjs-telegraf assembles it, with Telegram itself faked.
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getBotToken, TelegrafModule } from 'nestjs-telegraf';
import { Telegraf, Telegram } from 'telegraf';
import { AgentService } from 'src/agent/agent.service';
import { MonthMarksService } from 'src/agent/month-marks.service';
import { AppModule } from 'src/app.module';
import { ConversationService } from 'src/conversation/conversation.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { PaymentQuestions } from './payment-question.store';
import { telegrafOptions } from './polling';
import { TelegramModule } from './telegram.module';

const chat = { id: 5, type: 'private' };
const from = { id: 5, is_bot: false, first_name: 'x' };

describe('Telegram wiring', () => {
  let app: TestingModule;
  let bot: Telegraf;
  const agent = { handleMessage: jest.fn(async () => 'listo') };
  const questions = {
    open: jest.fn(),
    claim: jest.fn(async () => true),
    close: jest.fn(),
  };
  const callApi = jest
    .spyOn(Telegram.prototype, 'callApi')
    .mockImplementation(async () => ({ message_id: 1 }) as any);

  beforeAll(async () => {
    app = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        TelegrafModule.forRootAsync({
          useFactory: () => ({
            ...telegrafOptions({ get: () => '1:test' } as any),
            include: [TelegramModule],
            launchOptions: false,
          }),
        }),
        TelegramModule,
      ],
    })
      .overrideProvider(AgentService)
      .useValue(agent)
      .overrideProvider(ConversationService)
      .useValue({})
      .overrideProvider(MonthMarksService)
      .useValue({})
      .overrideProvider(PaymentQuestions)
      .useValue(questions)
      .overrideProvider(FinanceApiService)
      .useValue({ resolveUserByChannel: async () => ({ userId: 7 }) })
      .compile();
    await app.init();
    bot = app.get<Telegraf>(getBotToken(), { strict: false });
    bot.botInfo = { id: 1, username: 'bot' } as any;
  });

  afterAll(() => app.close().catch(() => undefined));

  const tap = {
    update_id: 2,
    callback_query: {
      id: 'q',
      from,
      chat_instance: 'c',
      data: 'De la cuenta',
      message: { message_id: 9, date: 1, chat, text: '?' },
    },
  };

  it('routes a button tap to the agent', async () => {
    await bot.handleUpdate(tap as any);

    expect(agent.handleMessage).toHaveBeenCalledWith(
      7,
      'De la cuenta',
      expect.any(Function),
    );
    expect(callApi).toHaveBeenCalledWith('answerCallbackQuery', {
      callback_query_id: 'q',
      text: undefined,
    });
  });

  // Telegraf's own handler rethrows, and that ends the polling loop.
  it('logs a failed update and keeps polling', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    bot.use(async () => {
      throw new Error('boom');
    });

    await expect(
      bot.handleUpdate({ update_id: 3, poll: {} } as any),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      'Update 3 failed: boom',
      expect.any(String),
    );
  });

  it('gives a slow update four minutes before polling goes on', () => {
    expect((bot as any).options.handlerTimeout).toBe(240_000);
  });

  it('is configured this way in the application', () => {
    const imports = (module: any): any[] => module.imports ?? [];
    const telegraf = (Reflect.getMetadata('imports', AppModule) as any[]).find(
      (entry) => entry.module === TelegrafModule,
    );
    const factory = imports(telegraf)
      .flatMap((core) => core.providers ?? [])
      .find((provider) => provider.inject?.includes(ConfigService)).useFactory;

    expect(factory({ get: () => '1:test' })).toMatchObject({
      token: '1:test',
      options: { handlerTimeout: 240_000 },
    });
  });
});
