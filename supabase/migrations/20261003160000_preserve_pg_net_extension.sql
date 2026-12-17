-- Preserve the local Supabase pg_net system extension across CLI/image
-- backup-and-restore upgrades. Brepia does not currently call pg_net directly,
-- but it was part of the accepted pre-upgrade database extension baseline.
CREATE EXTENSION IF NOT EXISTS pg_net;
