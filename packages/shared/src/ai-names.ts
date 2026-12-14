/**
 * The product name of a room AI's runtime, the same for every vendor: Slack, Discord and replays all say which AI
 * spoke, not only for Claude and Codex. Unknown runtimes read as "AI".
 */
const NAMES: Record<string, string> = {
  'claude-code': 'Claude', codex: 'Codex', grok: 'Grok', gemini: 'Gemini', antigravity: 'Antigravity', hermes: 'Hermes',
  custom: 'Agent', ollama: 'Ollama', 'cloud:openrouter': 'OpenRouter', 'cloud:anthropic': 'Claude', 'cloud:openai': 'ChatGPT', 'cloud:gemini': 'Gemini', 'cloud:xai': 'Grok', 'cloud:deepseek': 'DeepSeek',
};
export function aiVendorName(runtime: string | null | undefined): string {
  if (!runtime) return 'AI';
  if (NAMES[runtime]) return NAMES[runtime];
  if (runtime.startsWith('ollama:')) return 'Ollama';
  return 'AI';
}
