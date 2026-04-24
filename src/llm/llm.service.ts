import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';

@Injectable()
export class LlmService {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly logger = new Logger(LlmService.name);
  private available = true;

  constructor(private readonly config: ConfigService) {
    this.client = new Anthropic({
      apiKey: this.config.get('ANTHROPIC_API_KEY') || '',
    });
    this.model = this.config.get('LLM_MODEL') || 'claude-sonnet-4-6';
  }

  isAvailable(): boolean {
    return this.available;
  }

  async chat(
    system: string,
    messages: Anthropic.MessageParam[],
    tools?: Anthropic.Tool[],
  ): Promise<Anthropic.Message> {
    try {
      const response = await this.client.messages.create({
        model: this.model,
        max_tokens: 4096,
        system: [
          { type: 'text', text: system, cache_control: { type: 'ephemeral' } },
        ],
        messages,
        ...(tools?.length ? { tools } : {}),
        thinking: { type: 'adaptive' },
      });
      this.available = true;
      return response;
    } catch (error) {
      this.available = false;
      this.logger.error('LLM call failed', error?.message);
      throw error;
    }
  }
}
