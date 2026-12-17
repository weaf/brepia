import { createHash } from 'node:crypto';
import {
  ContentBlock,
  SessionUpdate,
  type StateUpdate,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import type { GenerationRunEventInput } from '@shared/generationRunEvent';
import type { Model } from '@shared/types';
import { createAcpTurnProvenance } from './aiTurnProvenance';
import { appendGenerationRunEvent } from './generationRunEventPersistence';

type AdapterInput = {
  generationRunId: string;
  userId: string;
  turnId: string;
  sessionId: string;
  actualModel: Model;
  /** A fresh resume is observation only; it cannot infer a new product turn. */
  origin: 'prompt' | 'resume';
};

export type AcpV2BridgeEvent = {
  eventId: string;
  sequence: number;
  kind:
    | 'receipt'
    | 'state'
    | 'assistant_message'
    | 'finished'
    | 'cancelled'
    | 'error'
    | 'stopped';
  sessionId: string;
  userMessageId?: string;
  assistantMessageId?: string;
  /** Whole current message text, including after a chunk; never telemetry. */
  text?: string;
  state?: string;
  stopReason?: string;
};

type Persist = (
  event: GenerationRunEventInput,
  sourceEventId: string,
) => Promise<unknown>;

function textOf(content: ContentBlock[]): string {
  return content
    .flatMap((block) => (ContentBlock.isText(block) ? [block.text] : []))
    .join('');
}

/**
 * Isolated v2 normalizer, with no transport, routing or session-store side effects.
 * Call beginResume BEFORE sending session/resume and endResume AFTER its response.
 * Chunks have no individual protocol identity: apply live chunks in wire order,
 * never content-deduplicate them. Replay must be bracketed, not guessed from text.
 */
export class AcpV2EventAdapter {
  private readonly input: AdapterInput;
  private receiptId?: string;
  private active = false;
  private terminal = false;
  private replaying = false;
  private replayCurrentTurn = false;
  private replayTurnConflict = false;
  private lastState?: string;
  private resumeState?: StateUpdate;
  private pending: UpdateSessionNotification[] = [];
  private readonly historicalIds = new Set<string>();
  private readonly messages = new Map<string, ContentBlock[]>();
  private readonly events: AcpV2BridgeEvent[] = [];
  private persisted = false;
  private persistenceTail: Promise<unknown> = Promise.resolve();

  constructor(input: AdapterInput, env: NodeJS.ProcessEnv = process.env) {
    if (env.BREPIA_EXPERIMENTAL_ACP_V2 !== '1')
      throw new Error('ACP_V2_DISABLED');
    if (
      ![
        input.generationRunId,
        input.userId,
        input.turnId,
        input.sessionId,
      ].every((id) => id.trim())
    ) {
      throw new Error('ACP_V2_INVALID_IDENTITY');
    }
    this.input = { ...input };
  }

  private identity(key: string): string {
    return `acp2:${createHash('sha256')
      .update(
        JSON.stringify([
          this.input.generationRunId,
          this.input.turnId,
          this.input.sessionId,
          this.receiptId ?? null,
          key,
        ]),
      )
      .digest('hex')}`;
  }

  private emit(
    kind: AcpV2BridgeEvent['kind'],
    fields: Partial<AcpV2BridgeEvent> = {},
  ): void {
    this.events.push({
      eventId: this.identity(
        kind === 'receipt'
          ? 'invocation'
          : kind === 'state' || kind === 'assistant_message'
            ? // Transient observations can legitimately repeat (A -> B -> A).
              // Their local sequence NEVER enters a persistent source identity.
              `${kind}:${this.events.length}`
            : 'terminal',
      ),
      sequence: this.events.length,
      kind,
      sessionId: this.input.sessionId,
      ...(this.receiptId ? { userMessageId: this.receiptId } : {}),
      ...fields,
    });
  }

  /** The prompt response acknowledges insertion only, never completion. */
  acceptReceipt(receipt: { messageId: string }): void {
    if (
      this.input.origin !== 'prompt' ||
      this.replaying ||
      !receipt.messageId.trim()
    ) {
      throw new Error('ACP_V2_INVALID_RECEIPT');
    }
    if (this.receiptId) {
      if (this.receiptId !== receipt.messageId)
        throw new Error('ACP_V2_RECEIPT_CHANGED');
      return;
    }
    if (this.terminal || this.historicalIds.has(receipt.messageId))
      throw new Error('ACP_V2_STALE_RECEIPT');
    this.receiptId = receipt.messageId;
    this.emit('receipt');
    const pending = this.pending;
    this.pending = [];
    for (const notification of pending) this.update(notification);
  }

  beginResume(): void {
    if (this.replaying || this.pending.length)
      throw new Error('ACP_V2_INVALID_RESUME');
    this.replaying = true;
    this.replayCurrentTurn = false;
    this.replayTurnConflict = false;
    this.resumeState = undefined;
  }

  endResume(): void {
    if (!this.replaying) throw new Error('ACP_V2_INVALID_RESUME');
    this.replaying = false;
    if (this.replayTurnConflict && !this.terminal) {
      this.resumeState = undefined;
      this.transportFailed();
      throw new Error('ACP_V2_RESUME_TURN_CONFLICT');
    }
    // Only an already observed active turn can end from the current snapshot.
    // Historical state transitions never establish a new active turn.
    if (this.active && this.resumeState) this.applyState(this.resumeState);
    this.resumeState = undefined;
  }

  update(notification: UpdateSessionNotification): void {
    if (notification.sessionId !== this.input.sessionId) return;
    const update = notification.update;
    if (this.replaying) {
      if (SessionUpdate.isStateUpdate(update)) this.resumeState = update;
      if (SessionUpdate.isUserMessage(update)) {
        if (this.replayCurrentTurn && update.messageId !== this.receiptId) {
          this.replayTurnConflict = true;
        }
        this.replayCurrentTurn = update.messageId === this.receiptId;
      }
      if ('messageId' in update && typeof update.messageId === 'string') {
        // A replayed receipt anchors messages created while disconnected to this
        // same turn. Never infer that association from replay arrival indexes.
        if (
          SessionUpdate.isAgentMessage(update) &&
          (this.messages.has(update.messageId) || this.replayCurrentTurn)
        ) {
          this.historicalIds.delete(update.messageId);
          if (
            update.content !== undefined ||
            !this.messages.has(update.messageId)
          ) {
            this.messages.set(
              update.messageId,
              structuredClone(update.content ?? []),
            );
          }
        } else if (!this.messages.has(update.messageId)) {
          this.historicalIds.add(update.messageId);
        }
      }
      return;
    }
    if (this.terminal || this.input.origin === 'resume') return;
    if (!this.receiptId) {
      if (this.pending.length >= 600) throw new Error('ACP_V2_PENDING_LIMIT');
      this.pending.push(structuredClone(notification));
      return;
    }
    if (SessionUpdate.isStateUpdate(update)) {
      this.applyState(update);
      return;
    }
    if (
      !SessionUpdate.isAgentMessage(update) &&
      !SessionUpdate.isAgentMessageChunk(update)
    )
      return;
    if (!this.active || this.historicalIds.has(update.messageId)) return;
    const previous = this.messages.get(update.messageId) ?? [];
    const content =
      update.sessionUpdate === 'agent_message_chunk'
        ? [...previous, update.content]
        : update.content === undefined
          ? previous
          : (update.content ?? []);
    if (
      JSON.stringify(content) === JSON.stringify(previous) &&
      this.messages.has(update.messageId)
    )
      return;
    this.messages.set(update.messageId, structuredClone(content));
    this.emit('assistant_message', {
      assistantMessageId: update.messageId,
      text: textOf(content),
    });
  }

  private applyState(update: StateUpdate): void {
    if (this.terminal) return;
    if (update.state === 'running' || update.state === 'requires_action')
      this.active = true;
    if (update.state === 'idle') {
      if (!this.active) return;
      this.active = false;
      this.terminal = true;
      const reason = update.stopReason;
      this.emit(
        reason === 'end_turn'
          ? 'finished'
          : reason === 'cancelled'
            ? 'cancelled'
            : reason === 'error'
              ? 'error'
              : 'stopped',
        {
          state: 'idle',
          // Unknown provider strings and error details can contain private text.
          ...(typeof reason === 'string' &&
          [
            'end_turn',
            'cancelled',
            'error',
            'max_tokens',
            'max_turn_requests',
            'refusal',
          ].includes(reason)
            ? { stopReason: reason }
            : {}),
        },
      );
      return;
    }
    const state = ['running', 'requires_action', 'unknown'].includes(
      update.state,
    )
      ? update.state
      : 'unknown';
    if (this.lastState !== state) this.emit('state', { state });
    this.lastState = state;
  }

  /** Transport failures are local observations; cancellation needs cancelled idle. */
  transportFailed(): void {
    if (this.terminal || this.input.origin === 'resume') return;
    this.pending = [];
    this.active = false;
    this.terminal = true;
    this.emit('error');
  }

  snapshot() {
    return {
      provenance: {
        ...createAcpTurnProvenance({ ...this.input, agent: 'codex' }),
        protocolVersion: 2 as const,
        ...(this.receiptId ? { userMessageId: this.receiptId } : {}),
        assistantMessageIds: [...this.messages.keys()],
      },
      events: structuredClone(this.events),
      messages: [...this.messages].map(([messageId, content]) => ({
        messageId,
        text: textOf(content),
      })),
      active: this.active,
      terminal: this.terminal,
    };
  }

  /** Only invocation telemetry fits today's schema. Lifecycle/provenance is NOT durable. */
  persistTelemetry(
    persist: Persist = (event, sourceEventId) =>
      appendGenerationRunEvent(
        this.input.generationRunId,
        this.input.userId,
        event,
        { sourceEventId },
      ),
  ): Promise<void> {
    const operation = this.persistenceTail
      .catch(() => undefined)
      .then(async () => {
        if (this.persisted || !this.receiptId) return;
        await persist(
          { kind: 'external_agent_invoked', invocationNumber: 1 },
          this.identity('invocation'),
        );
        this.persisted = true;
      });
    this.persistenceTail = operation;
    return operation;
  }
}
