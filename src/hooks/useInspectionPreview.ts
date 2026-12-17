import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { useQuery } from '@tanstack/react-query';

/** Load an already persisted, private multi-view inspection render.
 * Never generates or uploads new CAD artefacts from this display component.
 */
export function useInspectionPreview({
  toolCallId,
  conversationId,
  ownerId,
  enabled,
}: {
  toolCallId: string;
  conversationId: string;
  ownerId: string;
  enabled: boolean;
}) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['inspection-preview', ownerId, conversationId, toolCallId],
    queryFn: async (): Promise<string> => {
      const path = [
        ownerId,
        conversationId,
        'inspection-preview-' + toolCallId,
      ].join('/');
      const { data, error } = await supabase.storage
        .from('images')
        .download(path);
      if (error || !data) throw new Error('Inspection render unavailable');
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result === 'string') resolve(reader.result);
          else reject(new Error('Could not read inspection render'));
        };
        reader.onerror = () =>
          reject(new Error('Could not read inspection render'));
        reader.readAsDataURL(data);
      });
    },
    enabled: enabled && user?.id === ownerId && !!toolCallId,
    staleTime: Infinity,
    retry: false,
  });
}
