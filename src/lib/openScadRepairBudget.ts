/**
 * Limit automatic correction of deterministically measured OpenSCAD geometry
 * failures to two repair candidates after the original build, per user turn.
 * Other design/visual feedback remains on the existing continuation path.
 */
type ToolPart = { type: string; toolCallId?: string; output?: unknown };
type Message = { role: string; parts: readonly ToolPart[] };

export function shouldContinueMeasuredGeometryRepair(
  messages: readonly Message[],
): boolean {
  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === 'user') {
      lastUser = index;
      break;
    }
  }
  const seen = new Set<string>();
  const builds: ToolPart[] = [];
  for (const message of messages.slice(lastUser + 1)) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts) {
      if (part.type !== 'tool-build_parametric_model') continue;
      if (part.toolCallId && seen.has(part.toolCallId)) continue;
      if (part.toolCallId) seen.add(part.toolCallId);
      builds.push(part);
    }
  }
  if (builds.length < 3) return true;
  const output = builds[builds.length - 1].output;
  const message =
    output && typeof output === 'object' && 'message' in output
      ? (output as { message?: unknown }).message
      : null;
  return (
    typeof message !== 'string' ||
    !/\b(?:GEOMETRY_MISMATCH|HOLE_CENTERLINE_OBSTRUCTED)\b/.test(message)
  );
}
