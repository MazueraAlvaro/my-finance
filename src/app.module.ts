import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { TelegramModule } from './channels/telegram/telegram.module';
import { TelegrafModule } from 'nestjs-telegraf';
import { telegrafOptions } from './channels/telegram/polling';
import { sessionMiddleware } from './middleware/session.middleware';
import { ConfigModule, ConfigService } from '@nestjs/config';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    TelegrafModule.forRootAsync({
      useFactory: (configService: ConfigService) => ({
        ...telegrafOptions(configService),
        botName: 'Mis Finanzas',
        include: [TelegramModule],
        middlewares: [sessionMiddleware],
      }),
      inject: [ConfigService],
    }),
    TelegramModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
