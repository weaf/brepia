import { useQuery } from '@tanstack/react-query';
import { apiJson } from '@/services/api';

export type CodingAgentTransport = 'standard' | 'acp';

type Preferences = {
  runtimeOverrides?: Record<string, number | string>;
};

async function fetchPreferences(): Promise<Preferences> {
  return apiJson('ai-settings/preferences') as Promise<Preferences>;
}

export function codingAgentTransportFromPreferences(
  preferences: Preferences | undefined,
): CodingAgentTransport {
  return preferences?.runtimeOverrides?.['transport.codingAgentTransport'] ===
    'acp'
    ? 'acp'
    : 'standard';
}

export function shouldShowOpenCodeExecutionMode(
  isOpenCodeModel: boolean,
  transport: CodingAgentTransport | undefined,
): boolean {
  return isOpenCodeModel && transport === 'standard';
}

export function useCodingAgentTransport(): CodingAgentTransport | undefined {
  const query = useQuery({
    queryKey: ['ai-preferences'],
    queryFn: fetchPreferences,
    staleTime: 0,
  });

  if (query.data) return codingAgentTransportFromPreferences(query.data);
  if (query.isError) return 'standard';
  return undefined;
}
