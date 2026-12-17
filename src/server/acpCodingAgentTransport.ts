import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  client,
  methods,
  ndJsonStream,
  type ClientContext,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
} from '@agentclientprotocol/sdk/unstable';

const MAX_PROTOCOL_MESSAGE_BYTES = 8 * 1024 * 1024;
const MAX_SESSION_UPDATES = 5_000;
const MAX_TEXT_CHARS = 1_000_000;
const MAX_CONTINUATION_CONTEXT_CHARS = 100_000;
const PROCESS_EXIT_GRACE_MS = 2_000;

export type AcpCodingAgent = 'opencode' | 'codex';

export type AcpAgentCommand = {
  executable: string;
  args: string[];
};

export type AcpCodingAgentEvent =
  | {
      kind: 'assistant_text' | 'reasoning';
      text: string;
      update: SessionUpdate;
    }
  | {
      kind:
        | 'tool_call'
        | 'tool_update'
        | 'terminal'
        | 'file_change'
        | 'plan'
        | 'usage'
        | 'other';
      update: SessionUpdate;
    }
  | {
      kind: 'permission_denied';
      toolCallId?: string;
      decision: 'rejected' | 'cancelled';
    }
  | {
      kind: 'permission_allowed';
      toolCallId?: string;
      decision: 'allowed';
    };

export type AcpCodingAgentResult = {
  agent: AcpCodingAgent;
  sessionId: string;
  stopReason: string;
  assistantText: string;
  events: AcpCodingAgentEvent[];
  loadSessionSupported: boolean;
  recoveredLegacySession: boolean;
  childProcessClosed: boolean;
};

export type AcpCodingAgentRequest = {
  agent: AcpCodingAgent;
  cwd: string;
  prompt: string;
  model?: string;
  sessionConfig?: Array<{ configId: string; value: string }>;
  reasoningEffort?: 'low' | 'medium' | 'high';
  sessionId?: string;
  fallbackToNewSessionOnLoadFailure?: boolean;
  continuationContext?: string;
  onSessionResolved?: (session: {
    sessionId: string;
    recoveredLegacySession: boolean;
    reused: boolean;
  }) => Promise<void> | void;
  onPermissionRequest?: (
    request: RequestPermissionRequest,
  ) => Promise<RequestPermissionResponse> | RequestPermissionResponse;
  signal?: AbortSignal;
  timeoutMs?: number;
  onEvent?: (event: AcpCodingAgentEvent) => void;
  command?: AcpAgentCommand;
  environment?: NodeJS.ProcessEnv;
};

const BREPIA_ACP_AGENT = {
  prompt:
    "You are Brepia's ACP CAD generation runtime. Follow the complete Brepia contract in the user message exactly. Return only the requested final result.",
  // Mode-less OpenCode agents are subagents. Use a primary CAD agent rather
  // than any globally configured orchestration agent in ACP sessions.
  mode: 'primary',
  permission: { '*': 'deny', brepia_validate: 'allow' },
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds the in-memory OpenCode config overlay used for local/self-hosted ACP
 * models. Invalid or incompatible user config is deliberately preserved by
 * returning no overlay; a malformed environment value must never be silently
 * replaced with a Brepia-generated config.
 */
export function buildOpenCodeAcpEnvironmentOverlay(
  model: string | undefined,
  existingConfigContent: string | undefined,
  thinking?: boolean,
): NodeJS.ProcessEnv {
  if (!model?.startsWith('llama-swap/')) return {};

  let config: Record<string, unknown> = {};
  if (existingConfigContent !== undefined) {
    try {
      const parsed: unknown = JSON.parse(existingConfigContent);
      if (!isRecord(parsed)) return {};
      config = parsed;
    } catch {
      return {};
    }
  }

  const existingAgents = config.agent;
  if (existingAgents !== undefined && !isRecord(existingAgents)) return {};

  // Qwen3.8 defaults to extended thinking. For Brepia OpenSCAD generation
  // this can consume the entire ACP timeout before returning any CAD project.
  // Override only the requested local Qwen3.8 model, per ACP process, not the
  // user's global OpenCode or llama-swap settings.
  let scopedProvider: Record<string, unknown> | undefined;
  if (model.startsWith('llama-swap/qwen3.8-27b-')) {
    const modelId = model.slice('llama-swap/'.length);
    const providers = config.provider;
    if (providers !== undefined && !isRecord(providers)) return {};
    const localProvider = isRecord(providers?.['llama-swap'])
      ? providers['llama-swap']
      : {};
    const modelCatalog = localProvider.models;
    if (modelCatalog !== undefined && !isRecord(modelCatalog)) return {};
    const modelConfig = isRecord(modelCatalog?.[modelId])
      ? modelCatalog[modelId]
      : {};
    const modelOptions = isRecord(modelConfig.options)
      ? modelConfig.options
      : {};
    const existingTemplateOptions = isRecord(modelOptions.chat_template_kwargs)
      ? modelOptions.chat_template_kwargs
      : {};
    scopedProvider = {
      ...(isRecord(providers) ? providers : {}),
      'llama-swap': {
        ...localProvider,
        models: {
          ...(isRecord(modelCatalog) ? modelCatalog : {}),
          [modelId]: {
            ...modelConfig,
            options: {
              ...modelOptions,
              chat_template_kwargs: {
                ...existingTemplateOptions,
                enable_thinking: thinking ?? false,
                preserve_thinking: thinking ?? false,
              },
            },
          },
        },
      },
    };
  }

  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config,
      ...(scopedProvider ? { provider: scopedProvider } : {}),
      agent: {
        ...(isRecord(existingAgents) ? existingAgents : {}),
        'brepia-acp': BREPIA_ACP_AGENT,
      },
      default_agent: 'brepia-acp',
    }),
  };
}

export function buildAcpAgentCommand(
  agent: AcpCodingAgent,
  codexAdapterPath = resolve(process.cwd(), 'node_modules/.bin/codex-acp'),
): AcpAgentCommand {
  return agent === 'opencode'
    ? { executable: 'opencode', args: ['acp'] }
    : { executable: codexAdapterPath, args: [] };
}

export function mapAcpSessionUpdate(
  update: SessionUpdate,
): AcpCodingAgentEvent {
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    return {
      kind:
        update.sessionUpdate === 'agent_message_chunk'
          ? 'assistant_text'
          : 'reasoning',
      text: update.content.type === 'text' ? update.content.text : '',
      update,
    };
  }

  if (update.sessionUpdate === 'tool_call') {
    return { kind: toolUpdateKind(update), update };
  }

  if (update.sessionUpdate === 'tool_call_update') {
    return { kind: toolUpdateKind(update), update };
  }

  if (
    update.sessionUpdate === 'plan' ||
    update.sessionUpdate === 'plan_update' ||
    update.sessionUpdate === 'plan_removed'
  ) {
    return { kind: 'plan', update };
  }

  if (update.sessionUpdate === 'usage_update') {
    return { kind: 'usage', update };
  }

  return { kind: 'other', update };
}

function toolUpdateKind(
  update: Extract<
    SessionUpdate,
    { sessionUpdate: 'tool_call' | 'tool_call_update' }
  >,
): 'tool_call' | 'tool_update' | 'terminal' | 'file_change' {
  const content = 'content' in update ? update.content : undefined;
  if (content?.some((item) => item.type === 'terminal')) return 'terminal';
  if (
    ('locations' in update && Boolean(update.locations?.length)) ||
    content?.some((item) => item.type === 'diff')
  ) {
    return 'file_change';
  }
  return update.sessionUpdate === 'tool_call' ? 'tool_call' : 'tool_update';
}

export function defaultDenyAcpPermission(request: RequestPermissionRequest): {
  response: RequestPermissionResponse;
  event: Extract<AcpCodingAgentEvent, { kind: 'permission_denied' }>;
} {
  const rejectOption = request.options.find(
    (option) => option.kind === 'reject_once',
  );
  const toolCallId = request.toolCall.toolCallId;

  return rejectOption
    ? {
        response: {
          outcome: { outcome: 'selected', optionId: rejectOption.optionId },
        },
        event: { kind: 'permission_denied', toolCallId, decision: 'rejected' },
      }
    : {
        response: { outcome: { outcome: 'cancelled' } },
        event: { kind: 'permission_denied', toolCallId, decision: 'cancelled' },
      };
}

function flattenConfigValues(option: SessionConfigOption): string[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((item) =>
    'options' in item ? item.options.map((value) => value.value) : [item.value],
  );
}

export function resolveAcpReasoningEffortOption(
  options: SessionConfigOption[] | null | undefined,
  value: 'low' | 'medium' | 'high',
): { configId: string; value: string } {
  const option = options?.find(
    (candidate) =>
      candidate.id === 'reasoning_effort' ||
      candidate.id === 'effort' ||
      candidate.category === 'thought_level',
  );
  if (!option || !flattenConfigValues(option).includes(value)) {
    throw new Error('ACP agent does not advertise reasoning effort: ' + value);
  }
  return { configId: option.id, value };
}

function assertModelAvailable(
  options: SessionConfigOption[] | null | undefined,
  model: string,
): void {
  const modelOption = options?.find(
    (option) => option.category === 'model' || option.id === 'model',
  );
  if (!modelOption || !flattenConfigValues(modelOption).includes(model)) {
    throw new Error(
      `ACP agent does not advertise the requested model: ${model}`,
    );
  }
}

function childEnvironment(
  agent: AcpCodingAgent,
  environmentOverlay: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const childEnv = { ...process.env };
  if (agent === 'codex') {
    delete childEnv.CODEX_CONFIG;
    delete childEnv.CODEX_PATH;
    delete childEnv.CODEX_API_KEY;
    delete childEnv.OPENAI_API_KEY;
    childEnv.NO_BROWSER = '1';
    childEnv.INITIAL_AGENT_MODE = 'read-only';
  }
  return { ...childEnv, ...environmentOverlay };
}

function waitForClose(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise((resolveClose) => {
    const timer = setTimeout(resolveClose, timeoutMs);
    child.once('close', () => {
      clearTimeout(timer);
      resolveClose();
    });
  });
}

async function closeChild(
  child: ChildProcessWithoutNullStreams,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await waitForClose(child, PROCESS_EXIT_GRACE_MS);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await waitForClose(child, PROCESS_EXIT_GRACE_MS);
  }
}

export async function runAcpCodingAgent(
  request: AcpCodingAgentRequest,
): Promise<AcpCodingAgentResult> {
  if (!isAbsolute(request.cwd)) {
    throw new Error('ACP working directory must be an absolute path');
  }
  if (!request.prompt.trim()) {
    throw new Error('ACP prompt must not be empty');
  }
  if (
    request.continuationContext &&
    request.continuationContext.length > MAX_CONTINUATION_CONTEXT_CHARS
  ) {
    throw new Error('ACP continuation context exceeds the configured limit');
  }
  if (request.signal?.aborted) {
    throw new Error('ACP request was cancelled before startup');
  }

  const launch = request.command ?? buildAcpAgentCommand(request.agent);
  const child = spawn(launch.executable, launch.args, {
    cwd: request.cwd,
    env: childEnvironment(request.agent, request.environment),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.resume();

  const events: AcpCodingAgentEvent[] = [];
  let assistantText = '';
  let agentTextLength = 0;
  let updateError: Error | undefined;
  let limitCancellationRequested = false;
  let timeoutHandle: NodeJS.Timeout | undefined;
  let cancellationHandle: NodeJS.Timeout | undefined;
  let sessionId: string | undefined;
  let recoveredLegacySession = false;
  let signal: AbortSignal | undefined;
  let abortHandler: (() => void) | undefined;
  let result!: Omit<AcpCodingAgentResult, 'agent' | 'childProcessClosed'>;

  // ACP agents may split a single thought into thousands of tiny deltas.
  // Bound retained event *records*, not the number of wire notifications.
  // Preserve every callback in original order for live event persistence.
  const emit = (event: AcpCodingAgentEvent): void => {
    if (updateError) return;
    if ('text' in event) {
      agentTextLength += event.text.length;
      if (agentTextLength > MAX_TEXT_CHARS) {
        updateError = new Error('ACP text output limit exceeded');
        return;
      }
    }

    const previous = events[events.length - 1];
    const mergeText =
      'text' in event &&
      previous !== undefined &&
      'text' in previous &&
      previous.kind === event.kind;

    if (!mergeText && events.length >= MAX_SESSION_UPDATES) {
      updateError = new Error('ACP update limit exceeded');
      return;
    }
    if (mergeText && 'text' in previous) {
      previous.text += event.text;
    } else {
      events.push(event);
    }
    if (event.kind === 'assistant_text') assistantText += event.text;
    request.onEvent?.(event);
  };

  const cancelAfterLimit = (
    agent: ClientContext,
    currentSessionId: string,
  ): void => {
    if (!updateError || limitCancellationRequested) return;
    limitCancellationRequested = true;
    void agent
      .notify(methods.agent.session.cancel, { sessionId: currentSessionId })
      .catch(() => child.kill('SIGTERM'));
  };

  try {
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      { maxMessageBytes: MAX_PROTOCOL_MESSAGE_BYTES },
    );
    const app = client({ name: 'brepia-acp-spike' })
      .onNotification('session/update', ({ params, agent }) => {
        emit(mapAcpSessionUpdate(params.update));
        cancelAfterLimit(agent, params.sessionId);
      })
      .onRequest('session/request_permission', async ({ params, agent }) => {
        const response = request.onPermissionRequest
          ? await request.onPermissionRequest(params)
          : defaultDenyAcpPermission(params).response;
        const allowOption = params.options.find(
          (option) => option.kind === 'allow_once',
        );
        const allowed =
          response.outcome.outcome === 'selected' &&
          response.outcome.optionId === allowOption?.optionId;
        if (!allowed) {
          emit(defaultDenyAcpPermission(params).event);
        } else {
          emit({
            kind: 'permission_allowed',
            toolCallId: params.toolCall.toolCallId,
            decision: 'allowed',
          });
        }
        cancelAfterLimit(agent, params.sessionId);
        return response;
      });

    const operation = app.connectWith(stream, async (connection) => {
      const initialized = await connection.request(methods.agent.initialize, {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: {
          name: 'brepia-acp-spike',
          title: 'Brepia ACP transport spike',
          version: '0.0.1',
        },
      });
      if (initialized.protocolVersion !== 1) {
        throw new Error(
          `ACP agent negotiated unsupported protocol version ${initialized.protocolVersion}`,
        );
      }

      if (request.sessionId && !initialized.agentCapabilities?.loadSession) {
        throw new Error('ACP agent does not support session/load');
      }

      let configOptions: SessionConfigOption[] | null | undefined;
      if (request.sessionId) {
        try {
          const loaded = await connection.request(methods.agent.session.load, {
            cwd: request.cwd,
            mcpServers: [],
            sessionId: request.sessionId,
          });
          configOptions = loaded?.configOptions;
          sessionId = request.sessionId;
        } catch (error) {
          if (!request.fallbackToNewSessionOnLoadFailure) throw error;
          const created = await connection.request(methods.agent.session.new, {
            cwd: request.cwd,
            mcpServers: [],
          });
          configOptions = created.configOptions;
          sessionId = created.sessionId;
          recoveredLegacySession = true;
        }
      } else {
        const created = await connection.request(methods.agent.session.new, {
          cwd: request.cwd,
          mcpServers: [],
        });
        configOptions = created.configOptions;
        sessionId = created.sessionId;
      }
      if (!sessionId) throw new Error('ACP agent returned no session ID');

      if (request.model) {
        assertModelAvailable(configOptions, request.model);
        await connection.request(methods.agent.session.setConfigOption, {
          sessionId,
          configId:
            configOptions?.find(
              (option) => option.category === 'model' || option.id === 'model',
            )?.id ?? 'model',
          value: request.model,
        });
      }
      // Apply effort only when the active ACP agent advertises the requested
      // level; never silently substitute a different model or effort.
      if (request.reasoningEffort) {
        const effort = resolveAcpReasoningEffortOption(
          configOptions,
          request.reasoningEffort,
        );
        await connection.request(methods.agent.session.setConfigOption, {
          sessionId,
          ...effort,
        });
      }
      for (const selected of request.sessionConfig ?? []) {
        const option = configOptions?.find(
          (candidate) => candidate.id === selected.configId,
        );
        if (!option || !flattenConfigValues(option).includes(selected.value)) {
          throw new Error(
            `ACP agent does not advertise ${selected.configId}: ${selected.value}`,
          );
        }
        if (request.model && selected.configId === 'model') continue;
        await connection.request(methods.agent.session.setConfigOption, {
          sessionId,
          configId: selected.configId,
          value: selected.value,
        });
      }

      await request.onSessionResolved?.({
        sessionId,
        recoveredLegacySession,
        reused: Boolean(request.sessionId && !recoveredLegacySession),
      });

      signal = request.signal;
      if (signal?.aborted) {
        throw new Error('ACP request was cancelled before prompt');
      }
      abortHandler = () => {
        if (!sessionId) return;
        void connection
          .notify(methods.agent.session.cancel, { sessionId })
          .catch(() => child.kill('SIGTERM'));
        cancellationHandle = setTimeout(
          () => child.kill('SIGTERM'),
          PROCESS_EXIT_GRACE_MS,
        );
      };
      signal?.addEventListener('abort', abortHandler, { once: true });

      const response = await connection.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [
          {
            type: 'text',
            text:
              request.continuationContext &&
              (recoveredLegacySession || !request.sessionId)
                ? `${request.continuationContext}\n\nCurrent request:\n${request.prompt}`
                : request.prompt,
          },
        ],
      });
      if (updateError) throw updateError;

      return {
        sessionId,
        stopReason: response.stopReason,
        assistantText,
        events,
        loadSessionSupported: Boolean(
          initialized.agentCapabilities?.loadSession,
        ),
        recoveredLegacySession,
      };
    });

    const processError = new Promise<never>((_resolve, reject) => {
      child.once('error', reject);
    });
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        child.kill('SIGTERM');
        reject(
          new Error(
            `ACP ${request.agent} request timed out after ${request.timeoutMs ?? 120_000} ms`,
          ),
        );
      }, request.timeoutMs ?? 120_000);
    });

    result = await Promise.race([operation, processError, timeout]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (cancellationHandle) clearTimeout(cancellationHandle);
    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler);
    }
    await closeChild(child);
  }

  return {
    agent: request.agent,
    ...result,
    childProcessClosed: child.exitCode !== null || child.signalCode !== null,
  };
}
