export type CodexReasoningEffort = 'default' | 'low' | 'medium' | 'high';
export function isLocalQwenOpenCodeAcpModel(model: string): boolean {
  return model
    .toLowerCase()
    .startsWith('agent/opencode/llama-swap/qwen3.8-27b-');
}
export function isCodexAcpModel(model: string): boolean {
  return model.toLowerCase().startsWith('agent/codex/');
}
/** Per-request inference settings; never toggle global model configuration. */
export function acpTurnRequestOptions(
  model: string,
  thinking: boolean,
  codexReasoningEffort: CodexReasoningEffort,
): { thinking?: boolean; acpReasoningEffort?: 'low' | 'medium' | 'high' } {
  // The server is authoritative for routing. Client preferences can lag the
  // active ACP session, so include these scoped settings for eligible agent
  // models; standard transports ignore unsupported ACP-only request fields.
  if (isLocalQwenOpenCodeAcpModel(model)) return { thinking };
  if (isCodexAcpModel(model) && codexReasoningEffort !== 'default') {
    return { acpReasoningEffort: codexReasoningEffort };
  }
  return {};
}
