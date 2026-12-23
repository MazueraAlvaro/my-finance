import { Module } from '@nestjs/common';
import { TelegramUpdate } from './telegram.update';
import { AgentModule } from 'src/agent/agent.module';
import { FinanceApiModule } from 'src/finance-api/finance-api.module';

@Module({
  providers: [TelegramUpdate],
  imports: [AgentModule, FinanceApiModule],
})
export class TelegramModule {}
