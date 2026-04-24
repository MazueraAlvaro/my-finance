import { Injectable, Logger } from '@nestjs/common';
import { ConversationService } from 'src/conversation/conversation.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { LlmService } from 'src/llm/llm.service';
import Anthropic from '@anthropic-ai/sdk';
import { agentTools } from './agent.tools';

const MAX_ITERATIONS = 5;

const SYSTEM_PROMPT = `You are a personal finance assistant called "Mis Finanzas".
You help users track their bank transactions, review spending by category, and understand their financial situation.
When the user sends a message that looks like a bank transaction notification (SMS or alert), extract the transaction data and register it using the register_transaction tool.
Always respond in the same language the user writes in. Be concise and helpful.
Today's date: ${new Date().toISOString().split('T')[0]}.`;

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly llm: LlmService,
    private readonly conversation: ConversationService,
    private readonly financeApi: FinanceApiService,
  ) {}

  async handleMessage(userId: number, userMessage: string): Promise<string> {
    const history = await this.conversation.getHistory(String(userId));
    const messages: Anthropic.MessageParam[] = [
      ...history,
      { role: 'user', content: userMessage },
    ];

    let iterations = 0;
    while (iterations < MAX_ITERATIONS) {
      iterations++;

      const response = await this.llm.chat(SYSTEM_PROMPT, messages, agentTools);
      messages.push({ role: 'assistant', content: response.content });

      if (response.stop_reason !== 'tool_use') {
        const textBlock = response.content.find(
          (b): b is Anthropic.TextBlock => b.type === 'text',
        );
        const reply =
          textBlock?.text || 'Lo siento, no pude procesar tu mensaje.';
        await this.conversation.addMessages(String(userId), [
          { role: 'user', content: userMessage },
          { role: 'assistant', content: response.content },
        ]);
        return reply;
      }

      const toolUseBlocks = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of toolUseBlocks) {
        const result = await this.executeTool(userId, block);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: JSON.stringify(result),
        });
      }
      messages.push({ role: 'user', content: toolResults });
    }

    return 'Lo siento, no pude completar la operación.';
  }

  private async executeTool(
    userId: number,
    block: Anthropic.ToolUseBlock,
  ): Promise<unknown> {
    const args = block.input as Record<string, any>;
    this.logger.debug(`Executing tool: ${block.name}`, args);

    try {
      switch (block.name) {
        case 'register_transaction':
          return await this.financeApi.registerTransaction(userId, args);

        case 'get_transactions_by_cards':
          return await this.financeApi.getTransactionsByCards(
            userId,
            args.from,
            args.to,
          );

        case 'get_category_summary':
          return await this.financeApi.getCategorySummary(
            userId,
            args.from,
            args.to,
          );

        case 'get_credit_cards':
          return await this.financeApi.getCreditCards(userId);

        case 'get_transaction_categories':
          return await this.financeApi.getTransactionCategories();

        case 'get_month_by_date':
          return await this.financeApi.getMonthByDate(userId, args.date);

        default:
          return { error: `Unknown tool: ${block.name}` };
      }
    } catch (error) {
      this.logger.error(`Tool ${block.name} failed`, error?.message);
      return { error: error?.message || 'Tool execution failed' };
    }
  }
}
