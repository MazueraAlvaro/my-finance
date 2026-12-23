import { Module } from '@nestjs/common';
import { TelegramUpdate } from './telegram.update';
import { AgentModule } from 'src/agent/agent.module';
import { FinanceApiModule } from 'src/finance-api/finance-api.module';
import { PaymentQuestions } from './payment-question.store';
import { PollingGuard } from './polling';

@Module({
  providers: [TelegramUpdate, PaymentQuestions, PollingGuard],
  imports: [AgentModule, FinanceApiModule],
})
export class TelegramModule {}
