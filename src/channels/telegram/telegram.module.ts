import { Module } from '@nestjs/common';
import { TelegramUpdate } from './telegram.update';
import { AgentModule } from 'src/agent/agent.module';
import { FinanceApiModule } from 'src/finance-api/finance-api.module';
import { LlmModule } from 'src/llm/llm.module';

@Module({
  providers: [TelegramUpdate],
  imports: [AgentModule, FinanceApiModule, LlmModule],
})
export class TelegramModule {}
