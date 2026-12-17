export function shouldShowProcessingStatus({
  isLoading,
  isLastMessage,
  hasVisibleProgress,
}: {
  isLoading: boolean;
  isLastMessage: boolean;
  hasVisibleProgress: boolean;
}): boolean {
  return isLoading && isLastMessage && !hasVisibleProgress;
}

export function isChatSessionLoading({
  status,
  isRecoveringInterruptedTurn,
  handoffPending,
}: {
  status: string;
  isRecoveringInterruptedTurn: boolean;
  handoffPending: boolean;
}): boolean {
  return (
    status === 'submitted' ||
    status === 'streaming' ||
    isRecoveringInterruptedTurn ||
    handoffPending
  );
}
