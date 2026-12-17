import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { conversationAgentDir } from './conversationWorkspace';
import type { VerifiedAcpV2Session } from './acpV2ContinuationBridge';

const SCHEMA_VERSION = 1 as const;

/** An independent, opt-in checkpoint. It does not replace session.json. */
export type AcpV2CheckpointIdentity = {
  conversationId: string;
  userId: string;
  generationRunId: string;
  turnId: string;
  sessionId: string;
  actualModel: string;
};
export type AcpV2CheckpointOutcome =
  'finished' | 'cancelled' | 'error' | 'stopped';
type Started = AcpV2CheckpointIdentity & {
  schemaVersion: typeof SCHEMA_VERSION;
  protocolVersion: 2;
  agent: 'codex';
  transportKind: 'acp';
  phase: 'started';
};
type Terminal = Started & {
  phase: 'started';
  outcome: AcpV2CheckpointOutcome;
};
type OwnerCheck = (conversationId: string, userId: string) => Promise<boolean>;

function assertFields(values: readonly string[]): void {
  if (values.some((v) => typeof v !== 'string' || !v.trim() || v.length > 512))
    throw new Error('ACP_V2_CHECKPOINT_INVALID_IDENTITY');
}
function matches(expected: object, stored: unknown): boolean {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored))
    return false;
  return Object.entries(expected).every(
    ([key, value]) => (stored as Record<string, unknown>)[key] === value,
  );
}
function startedRecord(input: AcpV2CheckpointIdentity): Started {
  assertFields([
    input.conversationId,
    input.userId,
    input.generationRunId,
    input.turnId,
    input.sessionId,
    input.actualModel,
  ]);
  return {
    schemaVersion: SCHEMA_VERSION,
    protocolVersion: 2,
    agent: 'codex',
    transportKind: 'acp',
    phase: 'started',
    ...input,
  };
}
function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}
async function readRecord(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if (isMissing(error)) return null;
    throw new Error('ACP_V2_CHECKPOINT_UNREADABLE', { cause: error });
  }
}
async function writeOnce(path: string, value: object): Promise<void> {
  let handle;
  try {
    handle = await open(path, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(value) + '\n', 'utf8');
    await handle.sync();
  } finally {
    await handle?.close();
  }
  // Durably publish the newly created directory entry before allowing a
  // prompt to be submitted or a completed turn to be reused after restart.
  let directory;
  try {
    directory = await open(dirname(path), 'r');
    await directory.sync();
  } finally {
    await directory?.close();
  }
}

/**
 * Fail-closed per-turn journal for process-restart evidence.
 * The caller MUST provide an authoritative ownership check. All records are
 * metadata-only and append-only; unknown/in-flight turns are never reusable.
 * The same-turn create-exclusive write prevents simultaneous duplicate submits.
 * Cross-process ownership checks and source-branch validation remain product
 * integration gates; this class is not imported by any production route.
 */
export class AcpV2SessionCheckpoint {
  constructor(private readonly assertOwner: OwnerCheck) {}

  private async authorize(conversationId: string, userId: string) {
    if (
      typeof this.assertOwner !== 'function' ||
      !(await this.assertOwner(conversationId, userId))
    )
      throw new Error('ACP_V2_CHECKPOINT_UNAUTHORIZED');
  }

  private paths(conversationId: string, turnId: string) {
    // conversationAgentDir validates the conversation UUID.
    assertFields([turnId]);
    const root = join(
      conversationAgentDir(conversationId, 'codex'),
      'acp-v2-turns',
    );
    const key = createHash('sha256').update(turnId).digest('hex');
    return {
      root,
      started: join(root, key + '.started.json'),
      terminal: join(root, key + '.terminal.json'),
    };
  }

  async beginTurn(input: AcpV2CheckpointIdentity): Promise<void> {
    await this.authorize(input.conversationId, input.userId);
    const record = startedRecord(input);
    const path = this.paths(input.conversationId, input.turnId);
    await mkdir(path.root, { recursive: true, mode: 0o700 });
    try {
      await writeOnce(path.started, record);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EEXIST'
      )
        throw new Error('ACP_V2_CHECKPOINT_TURN_ALREADY_STARTED');
      throw error;
    }
  }

  async completeTurn(
    input: AcpV2CheckpointIdentity,
    outcome: AcpV2CheckpointOutcome,
  ): Promise<void> {
    await this.authorize(input.conversationId, input.userId);
    const expected = startedRecord(input);
    if (!['finished', 'cancelled', 'error', 'stopped'].includes(outcome))
      throw new Error('ACP_V2_CHECKPOINT_INVALID_OUTCOME');
    const paths = this.paths(input.conversationId, input.turnId);
    const prior = await readRecord(paths.started);
    if (!matches(expected, prior))
      throw new Error('ACP_V2_CHECKPOINT_START_MISMATCH');
    const terminal: Terminal = { ...expected, outcome };
    const existing = await readRecord(paths.terminal);
    if (existing !== null) {
      if (!matches(terminal, existing))
        throw new Error('ACP_V2_CHECKPOINT_TERMINAL_MISMATCH');
      return;
    }
    try {
      await writeOnce(paths.terminal, terminal);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EEXIST'
      )
        throw new Error('ACP_V2_CHECKPOINT_TERMINAL_CONFLICT');
      throw error;
    }
  }

  async loadVerified(
    input: Omit<AcpV2CheckpointIdentity, 'sessionId'>,
  ): Promise<VerifiedAcpV2Session> {
    await this.authorize(input.conversationId, input.userId);
    assertFields([
      input.conversationId,
      input.userId,
      input.generationRunId,
      input.turnId,
      input.actualModel,
    ]);
    const paths = this.paths(input.conversationId, input.turnId);
    const started = await readRecord(paths.started);
    if (
      !started ||
      typeof started !== 'object' ||
      !('sessionId' in started) ||
      typeof started.sessionId !== 'string'
    )
      throw new Error('ACP_V2_CHECKPOINT_NO_STARTED_TURN');
    const expected = startedRecord({ ...input, sessionId: started.sessionId });
    if (!matches(expected, started))
      throw new Error('ACP_V2_CHECKPOINT_IDENTITY_MISMATCH');
    const terminal = await readRecord(paths.terminal);
    if (terminal === null) throw new Error('ACP_V2_CHECKPOINT_UNCERTAIN_TURN');
    if (!matches(expected, terminal) || !('outcome' in (terminal as object)))
      throw new Error('ACP_V2_CHECKPOINT_TERMINAL_MISMATCH');
    if ((terminal as Terminal).outcome !== 'finished')
      throw new Error('ACP_V2_CHECKPOINT_NOT_SUCCESSFUL');
    return {
      conversationId: input.conversationId,
      sessionId: started.sessionId,
      protocolVersion: 2,
      agent: 'codex',
      transportKind: 'acp',
    };
  }
}
