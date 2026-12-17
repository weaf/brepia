import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
} from '@agentclientprotocol/sdk/unstable';
import type { GenerationRunEventInput } from '@shared/generationRunEvent';
import type { Model } from '@shared/types';
import { parseAgentResult } from './opencodeAgentResult';
import type { AgentParametricSourceKind } from './opencodeAgentResult';
import type { AiGenerationRunLifecycle } from './aiGenerationRunLifecycle';
import {
  createAcpTurnProvenance,
  type AiTurnProvenance,
} from './aiTurnProvenance';
import {
  buildOpenCodeAcpEnvironmentOverlay,
  runAcpCodingAgent,
  type AcpCodingAgent,
  type AcpCodingAgentEvent,
  type AcpCodingAgentRequest,
  type AcpCodingAgentResult,
} from './acpCodingAgentTransport';
import { appendGenerationRunEvent } from './generationRunEventPersistence';
import {
  getConversationAgentSession,
  recordConversationAgentSession,
} from './conversationWorkspaceAgents';

const MAX_CONTINUATION_CONTEXT_CHARS = 100_000;

export type AcpBridgeEventKind =
  | 'agent_started'
  | 'assistant_delta'
  | 'assistant_final'
  | 'reasoning'
  | 'plan'
  | 'usage'
  | 'tool_started'
  | 'tool_updated'
  | 'tool_result'
  | 'terminal'
  | 'file_change'
  | 'permission_outcome'
  | 'error'
  | 'cancelled'
  | 'finished';

export type AcpBridgeEvent = {
  eventId: string;
  sequence: number;
  kind: AcpBridgeEventKind;
  sessionId: string;
  agent: AcpCodingAgent;
  text?: string;
  toolCallId?: string;
  finishReason?: string;
  permissionDecision?: 'allowed' | 'rejected' | 'cancelled';
  toolStatus?: string;
  contextUsedTokens?: number;
  contextLimitTokens?: number;
  includeReasoning: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toolCallIdFor(event: AcpCodingAgentEvent): string | undefined {
  if (event.kind === 'permission_denied') return event.toolCallId;
  if (!('update' in event)) return undefined;
  const value: unknown = event.update;
  return isRecord(value) && typeof value.toolCallId === 'string'
    ? value.toolCallId
    : undefined;
}

function normalizedKind(
  event: AcpCodingAgentEvent,
): AcpBridgeEventKind | undefined {
  switch (event.kind) {
    case 'assistant_text':
      return 'assistant_delta';
    case 'reasoning':
      return 'reasoning';
    case 'tool_call':
      return 'tool_started';
    case 'tool_update':
      return 'tool_updated';
    case 'terminal':
      return 'terminal';
    case 'file_change':
      return 'file_change';
    case 'plan':
      return 'plan';
    case 'usage':
      return 'usage';
    case 'permission_denied':
    case 'permission_allowed':
      return 'permission_outcome';
    case 'other': {
      if (!('update' in event) || !isRecord(event.update)) return undefined;
      const update = event.update;
      if (
        update.sessionUpdate === 'tool_call_update' &&
        update.status === 'completed'
      ) {
        return 'tool_result';
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function toolStatusFor(event: AcpCodingAgentEvent): string | undefined {
  if (!('update' in event)) return undefined;
  const update: unknown = event.update;
  if (!isRecord(update)) return undefined;
  return typeof update.status === 'string' ? update.status : undefined;
}

function contextUsageFor(
  event: AcpCodingAgentEvent,
): Pick<AcpBridgeEvent, 'contextUsedTokens' | 'contextLimitTokens'> {
  if (
    event.kind !== 'usage' ||
    !isRecord(event.update) ||
    event.update.sessionUpdate !== 'usage_update'
  ) {
    return {};
  }
  const used = event.update.used;
  const size = event.update.size;
  if (
    typeof used !== 'number' ||
    !Number.isSafeInteger(used) ||
    used < 0 ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 1
  ) {
    return {};
  }
  return { contextUsedTokens: used, contextLimitTokens: size };
}

export function normalizeAcpTurnEvents(
  result: Pick<
    AcpCodingAgentResult,
    'agent' | 'sessionId' | 'assistantText' | 'events' | 'stopReason'
  >,
  options: { includeReasoning?: boolean; error?: unknown } = {},
): AcpBridgeEvent[] {
  const includeReasoning = options.includeReasoning ?? false;
  const events: AcpBridgeEvent[] = [];
  const append = (
    sequence: number,
    kind: AcpBridgeEventKind,
    fields: Omit<
      AcpBridgeEvent,
      | 'eventId'
      | 'sequence'
      | 'kind'
      | 'sessionId'
      | 'agent'
      | 'includeReasoning'
    > = {},
  ) => {
    const payload = {
      sequence,
      kind,
      ...fields,
    };
    events.push({
      eventId: createHash('sha256')
        .update(`${result.sessionId}:${JSON.stringify(payload)}`, 'utf8')
        .digest('hex'),
      sequence,
      kind,
      sessionId: result.sessionId,
      agent: result.agent,
      includeReasoning,
      ...fields,
    });
  };

  append(0, 'agent_started');
  let sequence = 1;
  result.events.forEach((event) => {
    const kind = normalizedKind(event);
    if (!kind) return;
    const text =
      'text' in event && typeof event.text === 'string'
        ? event.text
        : undefined;
    append(sequence++, kind, {
      ...(text !== undefined && (kind !== 'reasoning' || includeReasoning)
        ? { text }
        : {}),
      ...(toolCallIdFor(event) ? { toolCallId: toolCallIdFor(event) } : {}),
      ...(event.kind === 'permission_denied' ||
      event.kind === 'permission_allowed'
        ? { permissionDecision: event.decision }
        : {}),
      ...(toolStatusFor(event) ? { toolStatus: toolStatusFor(event) } : {}),
      ...contextUsageFor(event),
    });
    if (
      (event.kind === 'tool_update' ||
        event.kind === 'file_change' ||
        event.kind === 'terminal') &&
      ['completed', 'failed', 'cancelled'].includes(toolStatusFor(event) ?? '')
    ) {
      append(sequence++, 'tool_result', {
        ...(toolCallIdFor(event) ? { toolCallId: toolCallIdFor(event) } : {}),
        ...(toolStatusFor(event) ? { toolStatus: toolStatusFor(event) } : {}),
      });
    }
  });

  if (options.error !== undefined) {
    append(sequence, 'error');
  } else if (result.stopReason === 'cancelled') {
    append(sequence, 'cancelled', {
      finishReason: result.stopReason,
    });
  } else {
    append(sequence++, 'assistant_final', {
      text: result.assistantText,
    });
    append(sequence, 'finished', {
      finishReason: result.stopReason,
    });
  }
  return events;
}

export function generationEventForAcpEvent(
  event: AcpBridgeEvent,
): GenerationRunEventInput | undefined {
  if (event.kind === 'agent_started') {
    return { kind: 'external_agent_invoked', invocationNumber: 1 };
  }
  if (event.kind === 'usage' && event.contextUsedTokens !== undefined) {
    return {
      kind: 'context_usage',
      contextUsedTokens: event.contextUsedTokens,
      ...(event.contextLimitTokens !== undefined
        ? { contextLimitTokens: event.contextLimitTokens }
        : {}),
    };
  }
  return undefined;
}

export async function dispatchAcpTurnEvents(
  events: AcpBridgeEvent[],
  persist: (event: GenerationRunEventInput, identity: string) => Promise<void>,
  seenIdentities = new Set<string>(),
): Promise<void> {
  for (const event of events) {
    if (seenIdentities.has(event.eventId)) continue;
    const generationEvent = generationEventForAcpEvent(event);
    if (!generationEvent) continue;
    await persist(generationEvent, event.eventId);
    seenIdentities.add(event.eventId);
  }
}

export type ConversationContextMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
};

export function buildAcpContinuationContext(
  messages: ConversationContextMessage[],
): string {
  const unique = new Map<string, ConversationContextMessage>();
  for (const message of messages) {
    if (!message.id || !message.content.trim()) continue;
    unique.set(message.id, message);
  }
  const context = [
    'Authoritative Brepia conversation history (read-only; do not replace or rewrite it):',
    ...[...unique.values()].map(
      ({ role, content }) => `${role.toUpperCase()}:\n${content}`,
    ),
  ].join('\n\n');
  if (context.length > MAX_CONTINUATION_CONTEXT_CHARS) {
    throw new Error('ACP conversation history exceeds the continuation limit');
  }
  return context;
}

export type LegacyAcpSessionIdentity = {
  agent: AcpCodingAgent;
  sessionId: string | null;
  format: 'streaming-opencode' | 'cli' | 'acp' | 'legacy-marker';
};

export function legacyAcpSessionIdentity(input: {
  conversationId: string;
  agent: AcpCodingAgent;
  toolCallId: string;
}): LegacyAcpSessionIdentity | null {
  if (input.agent === 'opencode' && input.toolCallId.startsWith('stream-')) {
    const conversationIdentity = input.conversationId.replace(
      /[^a-z0-9]/gi,
      '',
    );
    return {
      agent: input.agent,
      sessionId: `ses_brepia_${conversationIdentity}`,
      format: 'streaming-opencode',
    };
  }
  const segments = input.toolCallId.split('.');
  if (
    segments[0] === 'cli-agent-session' &&
    segments[1] === input.agent &&
    segments[2]
  ) {
    let decoded = '';
    try {
      decoded = Buffer.from(segments[2], 'base64url').toString('utf8');
    } catch {
      decoded = '';
    }
    const valid =
      input.agent === 'opencode'
        ? decoded.startsWith('ses')
        : /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(decoded);
    return {
      agent: input.agent,
      sessionId: valid ? decoded : null,
      format: valid ? 'cli' : 'legacy-marker',
    };
  }
  if (
    segments[0] === 'acp-agent-session' &&
    segments[1] === input.agent &&
    segments[2]
  ) {
    try {
      const decoded = Buffer.from(segments[2], 'base64url')
        .toString('utf8')
        .trim();
      if (decoded) {
        return {
          agent: input.agent,
          sessionId: decoded,
          format: 'acp',
        };
      }
    } catch {
      // Fall through to legacy markers below.
    }
  }
  if (input.toolCallId.startsWith('cli-agent-')) {
    return {
      agent: input.agent,
      sessionId: null,
      format: 'legacy-marker',
    };
  }
  return null;
}

export function buildAcpSessionToolCallId(
  agent: AcpCodingAgent,
  sessionId: string,
  turnId: string,
): string {
  return `acp-agent-session.${agent}.${Buffer.from(sessionId, 'utf8').toString('base64url')}.${turnId}`;
}

function isInside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`));
}

export async function isAcpWorkspacePathContained(
  workspaceRoot: string,
  requestedPath: string,
): Promise<boolean> {
  if (!isAbsolute(workspaceRoot) || !isAbsolute(requestedPath)) return false;
  const realRoot = await realpath(workspaceRoot);
  const lexicalTarget = resolve(requestedPath);
  if (!isInside(resolve(workspaceRoot), lexicalTarget)) return false;

  let existingPath = lexicalTarget;
  while (true) {
    try {
      const realTarget = await realpath(existingPath);
      return isInside(realRoot, realTarget);
    } catch (error) {
      if (
        !isRecord(error) ||
        error.code !== 'ENOENT' ||
        existingPath === resolve(existingPath, '..')
      ) {
        return false;
      }
      existingPath = resolve(existingPath, '..');
    }
  }
}

function permissionSelection(
  request: RequestPermissionRequest,
  allow: boolean,
): RequestPermissionResponse {
  const option = request.options.find((candidate) =>
    allow ? candidate.kind === 'allow_once' : candidate.kind === 'reject_once',
  );
  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } };
}

export async function decideAcpPermission(
  request: RequestPermissionRequest,
  workspaceRoot: string,
): Promise<RequestPermissionResponse> {
  const tool = request.toolCall;
  const locations = tool.locations ?? [];
  const path = locations[0]?.path;
  const isBoundedRead =
    tool.name === 'read_file' &&
    locations.length === 1 &&
    typeof path === 'string' &&
    (await isAcpWorkspacePathContained(workspaceRoot, path));
  return permissionSelection(request, isBoundedRead);
}

function selectOptionValue(
  option: SessionConfigOption | undefined,
  requestedValue: string,
  label: string,
): { configId: string; value: string } {
  if (!option || option.type !== 'select') {
    throw new Error(`ACP agent cannot safely represent ${label}`);
  }
  const values = option.options.flatMap((item) =>
    'options' in item
      ? item.options.map((nested) => nested.value)
      : [item.value],
  );
  if (!values.includes(requestedValue)) {
    throw new Error(`ACP agent does not advertise ${label}: ${requestedValue}`);
  }
  return { configId: option.id, value: requestedValue };
}

export function mapAcpModelConfiguration(
  agent: AcpCodingAgent,
  options: SessionConfigOption[],
  requested: {
    model: string;
    provider?: string;
    reasoningEffort?: string;
    mode?: string;
  },
): Array<{ configId: string; value: string }> {
  const config = [
    selectOptionValue(
      options.find(
        (option) => option.category === 'model' || option.id === 'model',
      ),
      requested.model,
      'model',
    ),
  ];
  if (agent === 'opencode' && requested.provider !== undefined) {
    config.push(
      selectOptionValue(
        options.find(
          (option) =>
            option.id === 'provider' || option.category === 'provider',
        ),
        requested.provider,
        'provider',
      ),
    );
  }
  if (agent === 'codex') {
    if (requested.mode !== 'read-only') {
      throw new Error(
        'ACP Codex requires the explicitly advertised read-only mode',
      );
    }
    for (const [key, value] of [
      ['reasoning_effort', requested.reasoningEffort],
      ['mode', requested.mode],
    ] as const) {
      if (value === undefined) continue;
      config.push(
        selectOptionValue(
          options.find(
            (option) =>
              option.id === key ||
              option.category === key ||
              option.category ===
                (key === 'reasoning_effort' ? 'thought_level' : key),
          ),
          value,
          key,
        ),
      );
    }
  }
  return config;
}

export function parseAcpParametricResult(
  assistantText: string,
  sourceKind: AgentParametricSourceKind,
) {
  return parseAgentResult(assistantText, sourceKind);
}

const continuationTails = new Map<string, Promise<void>>();

async function withContinuationLock<T>(
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = continuationTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolveLock) => {
    release = resolveLock;
  });
  continuationTails.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (continuationTails.get(key) === current) continuationTails.delete(key);
  }
}

export async function runAcpLegacyContinuation(input: {
  agent: AcpCodingAgent;
  conversationId: string;
  userId: string;
  generationRunId: string;
  turnId: string;
  legacySession: LegacyAcpSessionIdentity;
  actualModel: Model;
  transportModel?: string | null;
  thinking?: boolean;
  reasoningEffort?: 'low' | 'medium' | 'high';
  sessionConfig?: Array<{ configId: string; value: string }>;
  cwd: string;
  prompt: string;
  history: ConversationContextMessage[];
  signal?: AbortSignal;
  timeoutMs?: number;
  lifecycle?: Pick<
    AiGenerationRunLifecycle,
    'responseReceived' | 'cancelled' | 'failed'
  >;
  command?: AcpCodingAgentRequest['command'];
  onEvent?: (event: AcpCodingAgentEvent) => void;
  persistGenerationEvent?: (
    event: GenerationRunEventInput,
    identity: string,
  ) => Promise<void>;
  run?: typeof runAcpCodingAgent;
}): Promise<{
  result: AcpCodingAgentResult;
  provenance: AiTurnProvenance;
  events: AcpBridgeEvent[];
  toolCallId: string;
}> {
  if (input.legacySession.agent !== input.agent) {
    throw new Error('ACP continuation agent does not match legacy history');
  }
  const lockKey = [
    input.conversationId,
    input.agent,
    input.legacySession.sessionId ?? 'no-legacy-id',
  ].join(':');
  return withContinuationLock(lockKey, async () => {
    const history = buildAcpContinuationContext(input.history);
    const existing = await getConversationAgentSession(
      input.conversationId,
      input.agent,
    );
    const loadId =
      existing?.transport === 'acp' &&
      existing.legacySessionId === input.legacySession.sessionId
        ? existing.sessionId
        : input.legacySession.sessionId;
    let provenance: AiTurnProvenance | undefined;
    const run = input.run ?? runAcpCodingAgent;
    const transportModel =
      input.transportModel === undefined
        ? input.actualModel
        : input.transportModel;
    const environment = buildOpenCodeAcpEnvironmentOverlay(
      input.agent === 'opencode' ? input.actualModel : undefined,
      process.env.OPENCODE_CONFIG_CONTENT,
      input.thinking,
    );
    let result: AcpCodingAgentResult;
    try {
      result = await run({
        agent: input.agent,
        cwd: input.cwd,
        prompt: input.prompt,
        ...(transportModel ? { model: transportModel } : {}),
        ...(input.sessionConfig ? { sessionConfig: input.sessionConfig } : {}),
        ...(input.reasoningEffort
          ? { reasoningEffort: input.reasoningEffort }
          : {}),
        ...(loadId ? { sessionId: loadId } : {}),
        fallbackToNewSessionOnLoadFailure: true,
        continuationContext: history,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.command ? { command: input.command } : {}),
        ...(Object.keys(environment).length ? { environment } : {}),
        ...(input.onEvent ? { onEvent: input.onEvent } : {}),
        onPermissionRequest: (request) =>
          decideAcpPermission(request, input.cwd),
        onSessionResolved: async (resolved) => {
          provenance = createAcpTurnProvenance({
            agent: input.agent,
            actualModel: input.actualModel,
            sessionId: resolved.sessionId,
            generationRunId: input.generationRunId,
            turnId: input.turnId,
          });
          await recordConversationAgentSession({
            conversationId: input.conversationId,
            agent: input.agent,
            transport: 'acp',
            model: input.actualModel,
            sessionId: resolved.sessionId,
            legacySessionId: input.legacySession.sessionId,
            reused: resolved.reused,
          });
        },
      });
    } catch (error) {
      const failedEvents = normalizeAcpTurnEvents(
        {
          agent: input.agent,
          sessionId:
            provenance?.sessionId ??
            input.legacySession.sessionId ??
            `turn-${input.turnId}`,
          assistantText: '',
          events: [],
          stopReason: input.signal?.aborted ? 'cancelled' : 'error',
        },
        input.signal?.aborted ? {} : { error },
      );
      const persistFailure =
        input.persistGenerationEvent ??
        (async (event: GenerationRunEventInput, identity: string) => {
          await appendGenerationRunEvent(
            input.generationRunId,
            input.userId,
            event,
            { sourceEventId: identity },
          );
        });
      await dispatchAcpTurnEvents(failedEvents, persistFailure);
      if (input.signal?.aborted) {
        await input.lifecycle?.cancelled();
      } else {
        await input.lifecycle?.failed('acp_transport_failed');
      }
      throw error;
    }
    if (!provenance) {
      throw new Error('ACP transport did not resolve a session identity');
    }
    const events = normalizeAcpTurnEvents(result);
    const persist =
      input.persistGenerationEvent ??
      (async (event: GenerationRunEventInput, identity: string) => {
        await appendGenerationRunEvent(
          input.generationRunId,
          input.userId,
          event,
          { sourceEventId: identity },
        );
      });
    await dispatchAcpTurnEvents(events, persist);
    if (result.stopReason === 'cancelled') {
      await input.lifecycle?.cancelled();
    } else {
      await input.lifecycle?.responseReceived();
    }
    return {
      result,
      provenance,
      events,
      toolCallId: buildAcpSessionToolCallId(
        input.agent,
        result.sessionId,
        input.turnId,
      ),
    };
  });
}
