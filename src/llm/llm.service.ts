import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

@Injectable()
export class LlmService {
  private readonly client: OpenAI;
  private readonly model: string;
  private readonly logger = new Logger(LlmService.name);
  private available = true;

  constructor(private readonly config: ConfigService) {
    this.client = new OpenAI({
      apiKey: this.config.get('OPENAI_KEY') || 'dummy',
      baseURL: this.config.get('OPENAI_URL') || 'http://localhost:8000/v1',
    });
    this.model = this.config.get('LLM_MODEL') || 'Qwen/Qwen3-4B';
  }

  isAvailable(): boolean {
    return this.available;
  }

  async chat(
    messages: OpenAI.ChatCompletionMessageParam[],
    tools?: OpenAI.ChatCompletionTool[],
  ): Promise<OpenAI.ChatCompletion> {
    try {
      const response = await this.client.chat.completions.create({
        model: this.model,
        messages,
        ...(tools && tools.length > 0 ? { tools } : {}),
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
