import { isAbsolute } from 'node:path';
import type { UpdateSessionNotification } from '@agentclientprotocol/sdk/experimental/v2/unstable';
import type { GenerationRunEventInput } from '@shared/generationRunEvent';
import type { AiGenerationRunLifecycle } from './aiGenerationRunLifecycle';
import {
  buildAcpContinuationContext,
  type ConversationContextMessage,
  type LegacyAcpSessionIdentity,
} from './acpProductIntegrationBridge';
import { AcpV2EventAdapter } from './acpV2EventAdapter';
import type {
  AcpV2CheckpointIdentity,
  AcpV2SessionCheckpoint,
} from './acpV2SessionCheckpoint';

/**
 * This evidence must come from an authenticated, server-owned v2 turn.
 * A legacy ACP marker (even one carrying a Codex UUID) is NOT such evidence.
 */
export type VerifiedAcpV2Session = {
  conversationId: string;
  sessionId: string;
  protocolVersion: 2;
  agent: 'codex';
  transportKind: 'acp';
};

export type AcpV2ContinuationDecision =
  | { kind: 'resume-v2'; sessionId: string; prompt: string }
  | {
      kind: 'new-v2';
      legacySessionId: string | null;
      prompt: string;
    };

export type AcpV2SessionTransport = {
  subscribe(
    observer: (notification: UpdateSessionNotification) => void,
  ): () => void;
  newSession(cwd: string): Promise<{ sessionId: string }>;
  resumeSession(sessionId: string, cwd: string): Promise<void>;
  promptSession(
    sessionId: string,
    prompt: string,
  ): Promise<{ messageId: string }>;
  cancelSession?(sessionId: string): Promise<void>;
};

type Lifecycle = Pick<
  AiGenerationRunLifecycle,
  'responseReceived' | 'cancelled' | 'failed'
>;

export type IsolatedAcpV2TurnInput = {
  conversationId: string;
  generationRunId: string;
  userId: string;
  turnId: string;
  cwd: string;
  actualModel: string;
  prompt: string;
  history: ConversationContextMessage[];
  legacySession: LegacyAcpSessionIdentity;
  verifiedV2Session?: VerifiedAcpV2Session;
  transport: AcpV2SessionTransport;
  /** Optional, authorized append-only checkpoint; no product runtime import. */
  checkpoint?: Pick<AcpV2SessionCheckpoint, 'beginTurn' | 'completeTurn'>;
  /** Explicit caller-owned persistence boundary; never touch a live DB implicitly. */
  persistGenerationEvent?: (
    event: GenerationRunEventInput,
    sourceEventId: string,
  ) => Promise<unknown>;
  lifecycle?: Lifecycle;
  signal?: AbortSignal;
  /** No implicit timeout: local CAD models may need much longer than a minute. */
  timeoutMs?: number;
};

/**
 * An old v1 session ID cannot be passed to ACP v2 session/resume.
 * Instead make a fresh v2 session and seed it from the authoritative
 * selected conversation branch. A v2 session is resumable only with
 * explicitly verified, same-conversation v2 provenance.
 */
export function planAcpV2Continuation(
  input: Pick<
    IsolatedAcpV2TurnInput,
    | 'conversationId'
    | 'legacySession'
    | 'verifiedV2Session'
    | 'history'
    | 'prompt'
  >,
): AcpV2ContinuationDecision {
  if (input.legacySession.agent !== 'codex')
    throw new Error('ACP_V2_AGENT_MISMATCH');
  if (!input.conversationId.trim() || !input.prompt.trim())
    throw new Error('ACP_V2_INVALID_CONTINUATION');
  const verified = input.verifiedV2Session;
  if (verified !== undefined) {
    if (
      verified.protocolVersion !== 2 ||
      verified.transportKind !== 'acp' ||
      verified.agent !== 'codex' ||
      verified.conversationId !== input.conversationId ||
      !verified.sessionId.trim()
    ) {
      throw new Error('ACP_V2_UNVERIFIED_SESSION');
    }
    return {
      kind: 'resume-v2',
      sessionId: verified.sessionId,
      prompt: input.prompt,
    };
  }
  const context = buildAcpContinuationContext(input.history);
  return {
    kind: 'new-v2',
    legacySessionId: input.legacySession.sessionId,
    prompt: input.history.length
      ? `${context}\n\nCurrent user request:\n${input.prompt}`
      : input.prompt,
  };
}

function terminalOutcome(
  adapter: AcpV2EventAdapter,
): 'finished' | 'cancelled' | 'error' | 'stopped' | undefined {
  const last = adapter.snapshot().events.at(-1)?.kind;
  switch (last) {
    case 'finished':
    case 'cancelled':
    case 'error':
    case 'stopped':
      return last;
    default:
      return undefined;
  }
}

/**
 * Optional, isolated v2 orchestration seam, NOT imported by product routes.
 * The transport can be wired to an SDK v2 client or a fixture. Do not log the
 * prompt, replay content, assistant output, or provider error text here.
 *
 * Notification subscription precedes prompt submission. Replay is explicitly
 * bracketed; prompt receipt is not completion. Only terminal state updates
 * drive generation lifecycle callbacks. Nothing here migrates legacy sessions.
 */
export async function runIsolatedAcpV2Turn(
  input: IsolatedAcpV2TurnInput,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<ReturnType<AcpV2EventAdapter['snapshot']>> {
  if (environment.BREPIA_EXPERIMENTAL_ACP_V2 !== '1')
    throw new Error('ACP_V2_DISABLED');
  if (
    !isAbsolute(input.cwd) ||
    ![
      input.generationRunId,
      input.userId,
      input.turnId,
      input.actualModel,
    ].every((id) => id.trim())
  )
    throw new Error('ACP_V2_INVALID_TURN_INPUT');

  if (
    input.timeoutMs !== undefined &&
    (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1)
  )
    throw new Error('ACP_V2_INVALID_TIMEOUT');
  const decision = planAcpV2Continuation(input);
  let adapter: AcpV2EventAdapter | undefined;
  let checkpointIdentity: AcpV2CheckpointIdentity | undefined;
  let sessionId: string | undefined;
  let dispose: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let resolveTerminal!: () => void;
  let rejectTerminal!: (error: Error) => void;
  const terminal = new Promise<void>((resolve, reject) => {
    resolveTerminal = resolve;
    rejectTerminal = reject;
  });
  // A prompt or resume request may fail before we start awaiting the state.
  void terminal.catch(() => undefined);

  try {
    dispose = input.transport.subscribe((notification) => {
      if (!adapter) return;
      try {
        adapter.update(notification);
        if (adapter.snapshot().terminal) resolveTerminal();
      } catch {
        rejectTerminal(new Error('ACP_V2_NOTIFICATION_FAILED'));
      }
    });

    sessionId =
      decision.kind === 'resume-v2'
        ? decision.sessionId
        : (await input.transport.newSession(input.cwd)).sessionId;
    if (!sessionId?.trim()) throw new Error('ACP_V2_NO_SESSION_ID');
    adapter = new AcpV2EventAdapter(
      {
        origin: 'prompt',
        generationRunId: input.generationRunId,
        userId: input.userId,
        turnId: input.turnId,
        sessionId,
        actualModel: input.actualModel,
      },
      environment,
    );

    if (decision.kind === 'resume-v2') {
      adapter.beginResume();
      // Resume errors must fail closed; never silently retry a potentially
      // started prompt in a new session.
      await input.transport.resumeSession(sessionId, input.cwd);
      adapter.endResume();
    }

    if (input.signal?.aborted) throw new Error('ACP_V2_PRE_ABORTED');
    checkpointIdentity = {
      conversationId: input.conversationId,
      userId: input.userId,
      generationRunId: input.generationRunId,
      turnId: input.turnId,
      sessionId,
      actualModel: input.actualModel,
    };
    // Write the uncertainty fence BEFORE sending the prompt. A crash between
    // begin and terminal leaves the turn non-resumable until reconciled.
    if (input.checkpoint) await input.checkpoint.beginTurn(checkpointIdentity);

    const receipt = await input.transport.promptSession(
      sessionId,
      decision.prompt,
    );
    adapter.acceptReceipt(receipt);
    if (adapter.snapshot().terminal) resolveTerminal();

    if (input.timeoutMs !== undefined) {
      timer = setTimeout(
        () => rejectTerminal(new Error('ACP_V2_TURN_TIMEOUT')),
        input.timeoutMs,
      );
    }
    if (input.signal) {
      const currentSession = sessionId;
      onAbort = () => {
        if (!input.transport.cancelSession) {
          rejectTerminal(new Error('ACP_V2_CANCEL_UNSUPPORTED'));
          return;
        }
        void input.transport
          .cancelSession(currentSession)
          .catch(() =>
            rejectTerminal(new Error('ACP_V2_CANCEL_NOTIFY_FAILED')),
          );
      };
      input.signal.addEventListener('abort', onAbort, { once: true });
      if (input.signal.aborted) onAbort();
    }
    // No hard-coded short timeout: the caller configures limits for the model.
    await terminal;
  } catch (error) {
    adapter?.transportFailed();
    await input.lifecycle?.failed('acp_v2_transport_failed');
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) input.signal?.removeEventListener('abort', onAbort);
    dispose?.();
  }

  if (!adapter) throw new Error('ACP_V2_NO_ADAPTER');
  const outcome = terminalOutcome(adapter);
  if (!outcome) throw new Error('ACP_V2_NO_TERMINAL_OUTCOME');

  if (input.persistGenerationEvent)
    await adapter.persistTelemetry(input.persistGenerationEvent);

  if (outcome === 'finished') await input.lifecycle?.responseReceived();
  else if (outcome === 'cancelled') await input.lifecycle?.cancelled();
  else
    await input.lifecycle?.failed(
      outcome === 'error' ? 'acp_v2_failed' : 'acp_v2_stopped',
    );

  if (input.checkpoint && checkpointIdentity)
    await input.checkpoint.completeTurn(checkpointIdentity, outcome);

  return adapter.snapshot();
}
