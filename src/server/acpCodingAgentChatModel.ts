import { mkdir } from 'node:fs/promises';

import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3Content,
  LanguageModelV3FinishReason,
  LanguageModelV3Prompt,
  LanguageModelV3StreamPart,
  LanguageModelV3Usage,
} from '@ai-sdk/provider';
import type { BrepProject } from '@shared/brepProject';
import {
  reconcileOpenScadProjectAssetManifest,
  resolveOpenScadAttachmentAssets,
} from '@shared/openScadProjectAssetReconciliation';
import type {
  OpenScadProject,
  OpenScadProjectAsset,
} from '@shared/openScadProject';
import type { Model } from '@shared/types';
import { buildPersistentCliAgentPrompt, currentArtifact } from './cliAgents';
import type {
  AcpCodingAgent,
  AcpCodingAgentEvent,
} from './acpCodingAgentTransport';
import {
  legacyAcpSessionIdentity,
  parseAcpParametricResult,
  runAcpLegacyContinuation,
  type ConversationContextMessage,
  type LegacyAcpSessionIdentity,
} from './acpProductIntegrationBridge';
import type { AiTurnProvenance } from './aiTurnProvenance';
import {
  buildAgentOutputContract,
  type AgentParametricSourceKind,
} from './opencodeAgentResult';
import { conversationAgentDir } from './conversationWorkspace';

const USAGE = (): LanguageModelV3Usage => ({
  inputTokens: {
    total: 0,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: {
    total: 0,
    text: undefined,
    reasoning: undefined,
  },
});

function finishReason(
  unified: LanguageModelV3FinishReason['unified'],
): LanguageModelV3FinishReason {
  return { unified, raw: unified };
}

function parseModelId(modelId: string): {
  agent: AcpCodingAgent;
  model: string;
} {
  const match = /^agent\/(opencode|codex)\/(.+)$/.exec(modelId);
  if (!match) throw new Error(`Unsupported ACP coding-agent model ${modelId}`);
  return {
    agent: match[1] as AcpCodingAgent,
    model: match[2],
  };
}

async function acpWorkdir(
  agent: AcpCodingAgent,
  conversationId: string,
): Promise<string> {
  const directory = conversationAgentDir(conversationId, agent);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return directory;
}

function toolCallIds(prompt: LanguageModelV3Prompt): string[] {
  const ids: string[] = [];
  for (const message of prompt) {
    const parts = Array.isArray(message.content)
      ? message.content
      : [message.content];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      const value = (part as unknown as Record<string, unknown>)['toolCallId'];
      if (typeof value === 'string') ids.push(value);
    }
  }
  return ids;
}

export function acpSessionIdentityFromPrompt(
  agent: AcpCodingAgent,
  conversationId: string,
  prompt: LanguageModelV3Prompt,
): LegacyAcpSessionIdentity {
  for (const toolCallId of toolCallIds(prompt).reverse()) {
    const identity = legacyAcpSessionIdentity({
      conversationId,
      agent,
      toolCallId,
    });
    if (identity) return identity;
  }
  return {
    agent,
    sessionId: null,
    format: 'legacy-marker',
  };
}

function codexSessionConfig(): Array<{ configId: string; value: string }> {
  return [{ configId: 'mode', value: 'read-only' }];
}

/** Only the immediate build-tool result triggers post-build completion mode. */
export function isAcpOpenScadBuildContinuation(
  prompt: LanguageModelV3Prompt,
): boolean {
  const last = prompt.at(-1);
  return (
    last?.role === 'tool' &&
    last.content.some(
      (part) =>
        part.type === 'tool-result' &&
        part.toolName === 'build_parametric_model',
    )
  );
}

const POST_BUILD_CONCLUSION_CONTRACT = [
  '<brepia_post_build_resolution>',
  'The current OpenSCAD project has ALREADY been compiled by Brepia.',
  'Do not reprint, re-create, or resend the project just to finish this turn.',
  'Unless a specific measured or visual failure requires a real revision,',
  'return immediately one JSON object with only a message field:',
  '{"message":"short evidence-based final response"}.',
  'State verified measurements and label unmeasured properties NOT_VERIFIED.',
  'Use at most four sentences. Do not narrate analysis, speculate about',
  'compiler volume counts as proof of disconnected parts, or use extra tools.',
  'Only return a revised complete project for a concrete required correction.',
  '</brepia_post_build_resolution>',
].join('\n');

export type AcpCodingAgentChatModelOptions = {
  userId: string;
  conversationId: string;
  generationRunId: string;
  turnId: string;
  history: ConversationContextMessage[];
  transportInstruction?: string;
  timeoutMs?: number;
  thinking?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  authoritativeAssets?: readonly OpenScadProjectAsset[];
  sourceKind?: AgentParametricSourceKind;
  currentBrepProject?: BrepProject;
  onProvenance?: (provenance: AiTurnProvenance) => void;
  run?: typeof runAcpLegacyContinuation;
};

export function acpCodingAgentChatModel(
  appModelId: string,
  options: AcpCodingAgentChatModelOptions,
): LanguageModelV3 {
  const { agent, model } = parseModelId(appModelId);
  const sourceKind = options.sourceKind ?? 'openscad';
  const run = options.run ?? runAcpLegacyContinuation;

  return {
    specificationVersion: 'v3',
    provider: `${agent}-acp`,
    modelId: appModelId,
    supportedUrls: {},
    async doStream(optionsForCall: LanguageModelV3CallOptions) {
      const legacySession = acpSessionIdentityFromPrompt(
        agent,
        options.conversationId,
        optionsForCall.prompt,
      );
      const cwd = await acpWorkdir(agent, options.conversationId);
      const actualModel = model as Model;
      const transportModel =
        agent === 'codex' && model === 'default' ? null : model;
      const postBuildConclusion =
        sourceKind === 'openscad' &&
        isAcpOpenScadBuildContinuation(optionsForCall.prompt);
      const prompt = [
        buildPersistentCliAgentPrompt(
          optionsForCall.prompt,
          Boolean(legacySession.sessionId),
          options.transportInstruction ?? '',
          {
            sourceKind,
            currentBrepProject: options.currentBrepProject,
          },
        ),
        buildAgentOutputContract(sourceKind),
        ...(postBuildConclusion ? [POST_BUILD_CONCLUSION_CONTRACT] : []),
      ].join('\n\n');

      const stream = new ReadableStream<LanguageModelV3StreamPart>({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });

          const textId = 'acp-agent-text';
          const reasoningId = 'acp-agent-reasoning';
          let textStarted = false;
          let reasoningStarted = false;
          let closed = false;

          const enqueue = (part: LanguageModelV3StreamPart) => {
            if (!closed) controller.enqueue(part);
          };
          const closeOpenParts = () => {
            if (textStarted) {
              enqueue({ type: 'text-end', id: textId });
              textStarted = false;
            }
            if (reasoningStarted) {
              enqueue({ type: 'reasoning-end', id: reasoningId });
              reasoningStarted = false;
            }
          };
          const onEvent = (event: AcpCodingAgentEvent) => {
            if (event.kind === 'assistant_text' && event.text) {
              // Do not expose unfinished post-build JSON as a final response.
              if (postBuildConclusion) return;
              if (!textStarted) {
                enqueue({ type: 'text-start', id: textId });
                textStarted = true;
              }
              enqueue({ type: 'text-delta', id: textId, delta: event.text });
              return;
            }
            if (event.kind === 'reasoning' && event.text) {
              if (!reasoningStarted) {
                enqueue({ type: 'reasoning-start', id: reasoningId });
                reasoningStarted = true;
              }
              enqueue({
                type: 'reasoning-delta',
                id: reasoningId,
                delta: event.text,
              });
            }
          };

          void run({
            agent,
            conversationId: options.conversationId,
            userId: options.userId,
            generationRunId: options.generationRunId,
            turnId: options.turnId,
            legacySession,
            actualModel,
            transportModel,
            ...(agent === 'codex'
              ? { sessionConfig: codexSessionConfig() }
              : model.startsWith('llama-swap/')
                ? {
                    // Explicitly select the scoped CAD mode even when resuming
                    // a session previously handled by a global OpenCode agent.
                    sessionConfig: [{ configId: 'mode', value: 'brepia-acp' }],
                  }
                : {}),
            cwd,
            prompt,
            history: options.history,
            signal: optionsForCall.abortSignal,
            timeoutMs: options.timeoutMs,
            ...(options.thinking !== undefined
              ? { thinking: options.thinking }
              : {}),
            ...(options.reasoningEffort
              ? { reasoningEffort: options.reasoningEffort }
              : {}),
            onEvent,
          })
            .then((turn) => {
              options.onProvenance?.(turn.provenance);

              if (optionsForCall.abortSignal?.aborted) {
                throw new Error('ACP coding-agent request was cancelled');
              }

              let parsed = parseAcpParametricResult(
                turn.result.assistantText,
                sourceKind,
              );
              if (sourceKind === 'openscad' && parsed.project) {
                const currentAssets =
                  currentArtifact(optionsForCall.prompt)?.project.assets ?? [];
                const authoritativeAssets = [
                  ...currentAssets,
                  ...(options.authoritativeAssets ?? []),
                ];
                const attachmentAssets = resolveOpenScadAttachmentAssets(
                  parsed.project as OpenScadProject,
                  authoritativeAssets,
                );
                parsed = {
                  ...parsed,
                  project: reconcileOpenScadProjectAssetManifest(
                    parsed.project as OpenScadProject,
                    [...authoritativeAssets, ...attachmentAssets],
                  ),
                };
              }

              closeOpenParts();
              if (parsed.project) {
                enqueue({
                  type: 'tool-call',
                  toolCallId: turn.toolCallId,
                  toolName:
                    sourceKind === 'brep'
                      ? 'build_brep_project'
                      : 'build_parametric_model',
                  input: JSON.stringify({
                    title:
                      sourceKind === 'brep'
                        ? (parsed.project as BrepProject).name
                        : 'Generated model',
                    version: 'v1',
                    project: parsed.project,
                    ...(sourceKind === 'openscad'
                      ? { message: parsed.message || 'Model generated.' }
                      : {}),
                  }),
                });
              } else if (
                parsed.message &&
                (postBuildConclusion ||
                  !turn.result.events.some(
                    (event) =>
                      event.kind === 'assistant_text' && Boolean(event.text),
                  ))
              ) {
                enqueue({ type: 'text-start', id: textId });
                enqueue({
                  type: 'text-delta',
                  id: textId,
                  delta: parsed.message,
                });
                enqueue({ type: 'text-end', id: textId });
              }
              enqueue({
                type: 'finish',
                finishReason: finishReason(
                  parsed.project ? 'tool-calls' : 'stop',
                ),
                usage: USAGE(),
              });
              closed = true;
              controller.close();
            })
            .catch((error) => {
              closeOpenParts();
              closed = true;
              controller.error(error);
            });
        },
      });

      return {
        stream,
        request: {},
        response: {},
      };
    },
    async doGenerate(optionsForCall) {
      const result = await this.doStream(optionsForCall);
      const content: LanguageModelV3Content[] = [];
      let finalReason = finishReason('stop');
      let usage = USAGE();
      const reader = result.stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.type === 'tool-call') {
            content.push({
              type: 'tool-call',
              toolCallId: value.toolCallId,
              toolName: value.toolName,
              input: value.input,
            });
          }
          if (value.type === 'text-delta') {
            content.push({ type: 'text', text: value.delta });
          }
          if (value.type === 'finish') {
            finalReason = value.finishReason;
            usage = value.usage;
          }
        }
      } finally {
        reader.releaseLock();
      }
      return {
        content,
        finishReason: finalReason,
        usage,
        request: {},
        response: { modelId: appModelId },
        warnings: [],
      };
    },
  };
}
