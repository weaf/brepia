import type { Message, ParametricArtifact } from '@shared/types';
import {
  getBuildParametricModelPart,
  getParametricArtifactEntrypointCode,
  replaceBuildParametricModelOutput,
  isParametricArtifact,
} from '@shared/parametricParts';
import { persistAssistantParts } from '@/services/messageService';
import { createSavedVariants } from './openScadPresets';
import {
  changeSavedVariant,
  type SavedVariantAction,
} from './savedVariantActions';

export function savedVariantContext(
  row: Message | undefined,
  artifact: ParametricArtifact,
) {
  const part = getBuildParametricModelPart(row?.parts);
  // Brepia's existing editor save path owns the last build in a message.
  // Refuse an older card rather than attach presets to a different build.
  if (
    !row ||
    !part ||
    part.state === 'input-streaming' ||
    !isParametricArtifact(part.input) ||
    part.input.version !== artifact.version ||
    part.input.title !== artifact.title ||
    part.input.project.entrypointPath !== artifact.project.entrypointPath
  )
    return null;
  const key = JSON.stringify([
    part.toolCallId,
    artifact.project.entrypointPath,
  ]);
  const saved =
    row.metadata?.openScadSavedVariants?.[key] ??
    createSavedVariants(
      row.metadata?.originalCode ??
        getParametricArtifactEntrypointCode(artifact),
    );
  return { row, key, saved };
}

/** One authenticated, atomic parts+metadata PATCH; no second storage path. */
export async function persistSavedVariantAction(
  row: Message,
  artifact: ParametricArtifact,
  action: SavedVariantAction,
) {
  const context = savedVariantContext(row, artifact);
  if (!context)
    throw new Error('Only the current build supports saved variants.');
  const { key, saved } = context;
  const result = changeSavedVariant(artifact.project, saved, action);
  const updatedArtifact = { ...artifact, project: result.project };
  const parts = replaceBuildParametricModelOutput(row.parts, updatedArtifact);
  const metadata = {
    ...row.metadata,
    originalCode:
      row.metadata?.originalCode ??
      getParametricArtifactEntrypointCode(artifact),
    openScadSavedVariants: {
      ...row.metadata?.openScadSavedVariants,
      [key]: result.saved,
    },
  };
  await persistAssistantParts({
    conversationId: row.conversation_id,
    messageId: row.id,
    parts,
    metadata,
  });
  return {
    row: { ...row, parts, metadata },
    artifact: updatedArtifact,
    skipped: result.skipped,
  };
}
