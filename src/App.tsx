import { AuthProvider } from '@/contexts/AuthProvider';
import { AppearanceProvider } from '@/contexts/AppearanceContext';
import { TooltipProvider } from './components/ui/tooltip';
import { Toaster } from './components/ui/toaster';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet } from '@tanstack/react-router';
import { MeshFilesProvider } from '@/contexts/MeshFilesContext';
import { PostHogProvider } from '@/contexts/PostHogProvider';
import { ErrorView } from '@/views/ErrorView';
import { isSupabaseConfigMissing } from '@/lib/supabase';
import { startLifecycleDiagnostics } from '@/lib/lifecycleDiagnostics';
import { useEffect } from 'react';

const queryClient = new QueryClient();
const lifecycleDiagnosticsEnabled =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_LIFECYCLE_DEBUG === '1';

function MissingConfig() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-adam-bg-secondary-dark">
      <div className="max-w-xl px-4 text-center text-red-500">
        Brepia is missing its Supabase configuration. Set VITE_SUPABASE_URL
        and VITE_SUPABASE_ANON_KEY in .env.local (see .env.local.template),
        then restart Brepia with ./start.sh.
      </div>
    </div>
  );
}

function App({ error }: { error?: unknown }) {
  useEffect(() => {
    if (!lifecycleDiagnosticsEnabled) return;
    return startLifecycleDiagnostics();
  }, []);

  return (
    <AppearanceProvider>
      {isSupabaseConfigMissing ? (
        <MissingConfig />
      ) : (
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <PostHogProvider>
              <MeshFilesProvider>
                <TooltipProvider delayDuration={0}>
                  <Toaster />
                  {error !== undefined ? (
                    <ErrorView error={error} />
                  ) : (
                    <Outlet />
                  )}
                </TooltipProvider>
              </MeshFilesProvider>
            </PostHogProvider>
          </AuthProvider>
        </QueryClientProvider>
      )}
    </AppearanceProvider>
  );
}

export default App;
