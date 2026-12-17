import type { AppUIMessage } from '@shared/chatAi';

/**
 * Tool setup text before a CAD build belongs to the artifact, not the chat
 * reply. Text emitted after the final build can be the user's final verdict.
 */
export function shouldShowCadAssistantText(
  conversationType: string,
  lastBuildIndex: number,
  partIndex: number,
): boolean {
  return (
    conversationType !== 'parametric' ||
    lastBuildIndex < 0 ||
    partIndex > lastBuildIndex
  );
}

/**
 * Persist a real assistant answer after the final OpenSCAD/BRep build, while
 * keeping non-user-facing setup text and intermediate repair narration hidden.
 * Do not invent an answer if the model returned no post-build text.
 */
export function retainPostBuildAssistantText(
  parts: AppUIMessage['parts'],
): AppUIMessage['parts'] {
  const lastBuildIndex = parts.reduce(
    (last, part, index) =>
      part.type === 'tool-build_parametric_model' ||
      part.type === 'tool-build_brep_project'
        ? index
        : last,
    -1,
  );
  if (lastBuildIndex < 0) return parts;

  return parts.filter(
    (part, index) => part.type !== 'text' || index > lastBuildIndex,
  );
}
