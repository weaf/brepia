import { env } from './env';

export function experimentalAcpCodingAgentsEnabled(
  value = env('BREPIA_EXPERIMENTAL_ACP_CODING_AGENTS'),
): boolean {
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

export function shouldUseExperimentalAcpCodingAgents(input: {
  enabled: boolean;
  transport: string;
  conversationType: string;
  modelId: string;
}): boolean {
  return (
    input.enabled &&
    input.transport === 'acp' &&
    input.conversationType === 'parametric' &&
    /^agent\/(?:opencode|codex)\//.test(input.modelId)
  );
}

/**
 * ACP adapters expose a completed external-agent result as a canonical AI SDK
 * tool call after the ACP turn has finished. They do not expose the native
 * provider tool-call surface that AI SDK's enforced tool choice targets.
 */
export function shouldForceNativeBuildToolChoice(input: {
  useExperimentalAcpCodingAgents: boolean;
  streamingOpenCode: boolean;
  supportsForcedToolChoice: boolean;
}): boolean {
  return (
    !input.useExperimentalAcpCodingAgents &&
    !input.streamingOpenCode &&
    input.supportsForcedToolChoice
  );
}
