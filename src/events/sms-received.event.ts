import crypto from 'crypto';

export class SmsReceivedEvent {
  constructor(
    rawText: string,
    source: string = 'telegram_bot',
    messageId?: string,
  ) {
    this.eventId = crypto.randomUUID();
    this.occurredAt = new Date();
    this.source = source;
    this.messageId = messageId || crypto.randomUUID();
    this.idempotencyKey = computeKey(rawText, source);
    this.rawText = rawText;
  }

  eventId: string;
  occurredAt: Date;
  source: string;
  messageId: string;
  idempotencyKey: string;
  rawText: string;
}

export function computeKey(rawText: string, source: string) {
  return (
    'sha256:' +
    crypto
      .createHash('sha256')
      .update(source + '|' + rawText.trim())
      .digest('hex')
  );
}
