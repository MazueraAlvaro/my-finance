import { Module } from '@nestjs/common';
import { SmsIngestionService } from './sms-ingestion.service';
import { ClientsModule, Transport } from '@nestjs/microservices';

@Module({
  imports: [
    ClientsModule.register([
      {
        name: 'SMS_INGESTION_SERVICE',
        transport: Transport.RMQ,
        options: {
          urls: [
            process.env.RABBITMQ_URL ||
              'amqp://cc_mq_user:cc_mq_pass@localhost:5672',
          ],
          queue: process.env.RABBITMQ_SMS_RECEIVED_QUEUE || 'q.sms.received',
          queueOptions: {
            durable: true,
            deadLetterExchange: 'events',
            deadLetterRoutingKey:
              process.env.RABBITMQ_SMS_RECEIVED_QUEUE_DLQ || 'sms.received.dlq',
          },
        },
      },
    ]),
  ],
  providers: [SmsIngestionService],
  exports: [SmsIngestionService],
})
export class SmsIngestionModule {}
