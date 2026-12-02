import type { EndpointKind } from '@auto-adv/schema';

/** 常见服务的预设，添加接入点时一键填好格式和地址。 */
export interface EndpointPreset {
  id: string;
  name: string;
  /** 接口格式，不写就是 OpenAI 兼容（25.2）。 */
  kind?: EndpointKind;
  baseURL: string;
  currency: 'USD' | 'CNY';
  needsKey: boolean;
  note?: string;
}

export const ENDPOINT_PRESETS: EndpointPreset[] = [
  { id: 'openai', name: 'OpenAI', baseURL: 'https://api.openai.com/v1', currency: 'USD', needsKey: true },
  { id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', currency: 'CNY', needsKey: true },
  {
    id: 'dashscope',
    name: '通义千问（阿里云百炼）',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    currency: 'CNY',
    needsKey: true,
  },
  { id: 'moonshot', name: 'Kimi（月之暗面）', baseURL: 'https://api.moonshot.cn/v1', currency: 'CNY', needsKey: true },
  { id: 'zhipu', name: '智谱 GLM', baseURL: 'https://open.bigmodel.cn/api/paas/v4', currency: 'CNY', needsKey: true },
  { id: 'siliconflow', name: '硅基流动', baseURL: 'https://api.siliconflow.cn/v1', currency: 'CNY', needsKey: true },
  { id: 'openrouter', name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', currency: 'USD', needsKey: true },
  { id: 'anthropic', name: 'Anthropic（Claude）', kind: 'anthropic', baseURL: 'https://api.anthropic.com', currency: 'USD', needsKey: true },
  {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'gemini',
    baseURL: 'https://generativelanguage.googleapis.com',
    currency: 'USD',
    needsKey: true,
  },
  {
    id: 'minimax-anthropic',
    name: 'MiniMax（Anthropic 格式）',
    kind: 'anthropic',
    baseURL: 'https://api.minimaxi.com/anthropic',
    currency: 'CNY',
    needsKey: true,
  },
  {
    id: 'deepseek-anthropic',
    name: 'DeepSeek（Anthropic 格式）',
    kind: 'anthropic',
    baseURL: 'https://api.deepseek.com/anthropic',
    currency: 'CNY',
    needsKey: true,
  },
  {
    id: 'moonshot-anthropic',
    name: 'Kimi（Anthropic 格式）',
    kind: 'anthropic',
    baseURL: 'https://api.moonshot.cn/anthropic',
    currency: 'CNY',
    needsKey: true,
  },
  {
    id: 'zhipu-anthropic',
    name: '智谱 GLM（Anthropic 格式）',
    kind: 'anthropic',
    baseURL: 'https://open.bigmodel.cn/api/anthropic',
    currency: 'CNY',
    needsKey: true,
  },
  {
    id: 'ollama',
    name: 'Ollama（本地）',
    baseURL: 'http://localhost:11434/v1',
    currency: 'USD',
    needsKey: false,
    note: '本地运行免费，价格可以留空',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio（本地）',
    baseURL: 'http://localhost:1234/v1',
    currency: 'USD',
    needsKey: false,
    note: '本地运行免费，价格可以留空',
  },
  {
    id: 'comfyui',
    name: 'ComfyUI（本地生图）',
    baseURL: 'http://127.0.0.1:8188',
    currency: 'CNY',
    needsKey: false,
    note: '只用在「图像」职责上：职责路由里接口类型选 ComfyUI，模型从 ComfyUI 读取',
  },
];
