import { Module } from '@nestjs/common';
import { AgentService } from './agent.service';
import { ConversationModule } from 'src/conversation/conversation.module';
import { FinanceApiModule } from 'src/finance-api/finance-api.module';
import { LlmModule } from 'src/llm/llm.module';

@Module({
  imports: [LlmModule, ConversationModule, FinanceApiModule],
  providers: [AgentService],
  exports: [AgentService],
})
export class AgentModule {}
