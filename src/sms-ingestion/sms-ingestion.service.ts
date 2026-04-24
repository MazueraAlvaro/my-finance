import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  MessageChannel,
  SmsReceivedEvent,
} from 'src/events/sms-received.event';

@Injectable()
export class SmsIngestionService {
  constructor(
    @Inject('SMS_INGESTION_SERVICE') private readonly client: ClientProxy,
  ) {}

  receiveSms(smsData: string, channel: MessageChannel, chatId: string) {
    const event = new SmsReceivedEvent(smsData, channel, chatId);
    return this.client
      .emit<string, SmsReceivedEvent>('sms.received', event)
      .subscribe({
        error: (err) => {
          console.error('Error from SMS ingestion microservice:', err);
        },
      });
  }
}
