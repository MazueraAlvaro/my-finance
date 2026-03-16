import { Injectable, Logger } from '@nestjs/common';
import { ConversationService } from 'src/conversation/conversation.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { LlmService } from 'src/llm/llm.service';
import OpenAI from 'openai';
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

  async handleMessage(
    userId: number,
    userMessage: string,
    chatId: string,
  ): Promise<string> {
    const history = await this.conversation.getHistory(String(userId));

    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...history,
      { role: 'user', content: userMessage },
    ];

    let iterations = 0;
    while (iterations < MAX_ITERATIONS) {
      iterations++;

      const response = await this.llm.chat(messages, agentTools);
      const choice = response.choices[0];
      const assistantMessage = choice.message;

      messages.push(assistantMessage);

      if (
        choice.finish_reason !== 'tool_calls' ||
        !assistantMessage.tool_calls
      ) {
        const reply =
          assistantMessage.content || 'Lo siento, no pude procesar tu mensaje.';
        await this.conversation.addMessages(String(userId), [
          { role: 'user', content: userMessage },
          { role: 'assistant', content: reply },
        ]);
        return reply;
      }

      for (const toolCall of assistantMessage.tool_calls) {
        const toolResult = await this.executeTool(userId, toolCall);
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify(toolResult),
        });
      }
    }

    return 'Lo siento, no pude completar la operación.';
  }

  private async executeTool(
    userId: number,
    toolCall: OpenAI.ChatCompletionMessageToolCall,
  ): Promise<unknown> {
    const fn = (toolCall as any).function as {
      name: string;
      arguments: string;
    };
    const args = JSON.parse(fn.arguments || '{}');
    this.logger.debug(`Executing tool: ${fn.name}`, args);

    try {
      switch (fn.name) {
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

        case 'get_months':
          return await this.financeApi.getMonths(userId);

        default:
          return { error: `Unknown tool: ${fn.name}` };
      }
    } catch (error) {
      this.logger.error(`Tool ${fn.name} failed`, error?.message);
      return { error: error?.message || 'Tool execution failed' };
    }
  }
}
