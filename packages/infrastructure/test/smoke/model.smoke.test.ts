import { describe, expect, it } from 'vitest';
import type { ModelPort as IModelPort } from '@paochi/contracts';
import { ModelPort } from '../../src/model.js';

describe('ModelPort: 大模型远程连接实弹冒烟测试', () => {
  it('SMOKE-MODEL-01: 能基于配置成功初始化并与大模型建立真实连接完成问答', async () => {
    const protocol = (process.env.TEST_MODEL_PROTOCOL || 'Response') as
      | 'Response'
      | 'Chat-Completetions'
      | 'Anthropic Messeages';
    const baseUrl = process.env.TEST_MODEL_BASE_URL || 'https://api.deepseek.com';
    const modelName = process.env.TEST_MODEL_NAME || 'deepseek-chat';
    const apiKey = process.env.TEST_MODEL_API_KEY?.trim() || '';

    expect(
      apiKey,
      '必须在 .env 中设置 TEST_MODEL_API_KEY 密钥才能执行真实模型连接测试',
    ).toBeTruthy();

    const client = new (ModelPort as unknown as IModelPort)({
      protocol,
      base_url: baseUrl,
      api_key: apiKey,
      model: modelName,
      timeout: 30000,
    });

    console.log(`[Smoke Model] 正在通过 ${protocol} 协议向 ${baseUrl} (${modelName}) 发起真实连接测试...`);
    const response = await client.callModel({
      messages: [
        {
          role: 'user',
          content: '请回复一个单词: pong',
        },
      ],
    });

    expect(response, '模型调用必须返回有效响应结构').toBeDefined();
    expect(response.text, '真实模型必须返回有效的文本回复').toBeTruthy();
    console.log('[Smoke Model] 真实模型连接成功，收到回复:', response.text);
  }, 45000);
});
