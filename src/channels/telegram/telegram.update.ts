import { Logger } from '@nestjs/common';
import {
  Ctx,
  Hears,
  Message,
  On,
  Sender,
  Start,
  Update,
} from 'nestjs-telegraf';
import { SmsIngestionService } from 'src/sms-ingestion/sms-ingestion.service';
import { Context } from 'telegraf';

@Update()
export class TelegramUpdate {
  constructor(private readonly smsIngestionService: SmsIngestionService) {}

  private readonly logger = new Logger(TelegramUpdate.name);

  @Start()
  onStart(@Sender('id') senderId: string): string {
    this.logger.log(`User ${senderId} started the bot.`);
    return 'Bienvenido al Miy Finance Bot! ¿En qué puedo ayudarte hoy?';
  }

  @Hears(['Hola'])
  async onGreeting(
    @Sender('id') userId: string,
    @Ctx() ctx: Context,
  ): Promise<void> {
    const chatId = ctx.chat?.id;
    this.logger.log(`Greeting received from user ${userId} in chat ${chatId}`);
    await ctx.reply('¡Hola! tu chat ID es ' + chatId);
  }

  @On('text')
  onMessage(
    @Message('text') text: string,
    @Sender('id') senderId: string,
  ): string {
    this.logger.log(`Received message from user ${senderId}: ${text}`);
    this.smsIngestionService.receiveSms(text);
    return 'Transacción recibida.';
  }
}
