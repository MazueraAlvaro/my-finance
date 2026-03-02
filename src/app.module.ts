import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { TelegramModule } from './channels/telegram/telegram.module';
import { TelegrafModule } from 'nestjs-telegraf';
import { sessionMiddleware } from './middleware/session.middleware';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { SmsIngestionModule } from './sms-ingestion/sms-ingestion.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    TelegrafModule.forRootAsync({
      useFactory: (configService: ConfigService) => ({
        botName: 'Mis Finanzas',
        token: configService.get('TELEGRAM_BOT_TOKEN') || '',
        include: [TelegramModule],
        middlewares: [sessionMiddleware],
      }),
      inject: [ConfigService],
    }),
    TelegramModule,
    SmsIngestionModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
