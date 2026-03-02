import { Module } from '@nestjs/common';
import { TelegramUpdate } from './telegram.update';
import { SmsIngestionModule } from 'src/sms-ingestion/sms-ingestion.module';

@Module({
  providers: [TelegramUpdate],
  imports: [SmsIngestionModule],
})
export class TelegramModule {}
