import { Module } from '@nestjs/common';
import { PendingMessagesService } from './pending-messages.service';
import { AgentModule } from 'src/agent/agent.module';
import { FinanceApiModule } from 'src/finance-api/finance-api.module';
import { LlmModule } from 'src/llm/llm.module';

@Module({
  imports: [AgentModule, FinanceApiModule, LlmModule],
  providers: [PendingMessagesService],
})
export class PendingMessagesModule {}
