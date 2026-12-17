import { Button } from '@/components/ui/button';
import { useNavigate } from '@tanstack/react-router';
import * as Sentry from '@sentry/react';
import { useEffect } from 'react';

export function ErrorView({ error }: { error?: unknown }) {
  const navigate = useNavigate();

  useEffect(() => {
    if (error) {
      Sentry.captureException(error);
    }
  }, [error]);

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-adam-bg-secondary-dark">
      <h1 className="text-2xl font-bold text-adam-text-primary">
        Brepia couldn't load this page.
      </h1>
      <p className="text-center text-adam-text-secondary">
        Try returning to the home page and opening your project again. If the
        problem continues, contact your Brepia administrator and include the
        time of the error.
      </p>
      <Button onClick={() => navigate({ to: '/' })}>Return to Brepia</Button>
    </div>
  );
}
