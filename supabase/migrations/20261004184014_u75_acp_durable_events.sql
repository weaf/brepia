alter table "public"."generation_runs" drop constraint "generation_runs_transport_kind_check";

alter table "public"."generation_run_events" add column "source_event_id" text;

CREATE UNIQUE INDEX generation_run_events_run_source_event_id_key ON public.generation_run_events USING btree (generation_run_id, source_event_id) WHERE (source_event_id IS NOT NULL);

alter table "public"."generation_run_events" add constraint "generation_run_events_source_event_id_length_check" CHECK (((source_event_id IS NULL) OR ((char_length(btrim(source_event_id)) > 0) AND (char_length(source_event_id) <= 128)))) not valid;

alter table "public"."generation_run_events" validate constraint "generation_run_events_source_event_id_length_check";

alter table "public"."generation_runs" add constraint "generation_runs_transport_kind_check" CHECK (((transport_kind IS NULL) OR (transport_kind = ANY (ARRAY['direct'::text, 'opencode'::text, 'codex'::text, 'cli-agent'::text, 'acp'::text])))) not valid;

alter table "public"."generation_runs" validate constraint "generation_runs_transport_kind_check";

set check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.append_generation_run_event_idempotent(p_generation_run_id uuid, p_user_id uuid, p_kind text, p_source_event_id text, p_invocation_number bigint DEFAULT NULL::bigint, p_candidate_number bigint DEFAULT NULL::bigint, p_build_attempt_number bigint DEFAULT NULL::bigint, p_model_step_number bigint DEFAULT NULL::bigint, p_repair_count bigint DEFAULT NULL::bigint, p_error_code text DEFAULT NULL::text, p_error_message text DEFAULT NULL::text, p_context_used_tokens bigint DEFAULT NULL::bigint, p_context_limit_tokens bigint DEFAULT NULL::bigint)
 RETURNS SETOF public.generation_run_events
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
    v_sequence bigint;
    v_event "public"."generation_run_events"%ROWTYPE;
BEGIN
    -- Serializing on the durable parent makes per-run sequence assignment safe
    -- even when multiple trusted runtime paths emit telemetry concurrently.
    PERFORM 1
    FROM "public"."generation_runs"
    WHERE "id" = p_generation_run_id
      AND "user_id" = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'generation run % is not owned by user %', p_generation_run_id, p_user_id
            USING ERRCODE = 'P0002';
    END IF;

    IF p_source_event_id IS NOT NULL THEN
        SELECT *
        INTO v_event
        FROM "public"."generation_run_events"
        WHERE "generation_run_id" = p_generation_run_id
          AND "source_event_id" = p_source_event_id;

        IF FOUND THEN
            RETURN NEXT v_event;
            RETURN;
        END IF;
    END IF;

    SELECT COALESCE(MAX("sequence"), 0) + 1
    INTO v_sequence
    FROM "public"."generation_run_events"
    WHERE "generation_run_id" = p_generation_run_id;

    INSERT INTO "public"."generation_run_events" (
        "generation_run_id",
        "user_id",
        "sequence",
        "kind",
        "source_event_id",
        "invocation_number",
        "candidate_number",
        "build_attempt_number",
        "model_step_number",
        "repair_count",
        "error_code",
        "error_message",
        "context_used_tokens",
        "context_limit_tokens"
    ) VALUES (
        p_generation_run_id,
        p_user_id,
        v_sequence,
        p_kind,
        p_source_event_id,
        p_invocation_number,
        p_candidate_number,
        p_build_attempt_number,
        p_model_step_number,
        p_repair_count,
        p_error_code,
        p_error_message,
        p_context_used_tokens,
        p_context_limit_tokens
    )
    RETURNING * INTO v_event;

    -- Keep only the newest bounded window without renumbering durable events.
    DELETE FROM "public"."generation_run_events"
    WHERE "id" IN (
        SELECT "id"
        FROM "public"."generation_run_events"
        WHERE "generation_run_id" = p_generation_run_id
        ORDER BY "sequence" DESC
        OFFSET 128
    );

    RETURN NEXT v_event;
    RETURN;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.append_generation_run_event(p_generation_run_id uuid, p_user_id uuid, p_kind text, p_invocation_number bigint DEFAULT NULL::bigint, p_candidate_number bigint DEFAULT NULL::bigint, p_build_attempt_number bigint DEFAULT NULL::bigint, p_model_step_number bigint DEFAULT NULL::bigint, p_repair_count bigint DEFAULT NULL::bigint, p_error_code text DEFAULT NULL::text, p_error_message text DEFAULT NULL::text, p_context_used_tokens bigint DEFAULT NULL::bigint, p_context_limit_tokens bigint DEFAULT NULL::bigint)
 RETURNS SETOF public.generation_run_events
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
    SELECT *
    FROM "public"."append_generation_run_event_idempotent"(
        p_generation_run_id,
        p_user_id,
        p_kind,
        NULL,
        p_invocation_number,
        p_candidate_number,
        p_build_attempt_number,
        p_model_step_number,
        p_repair_count,
        p_error_code,
        p_error_message,
        p_context_used_tokens,
        p_context_limit_tokens
    );
$function$
;
COMMENT ON FUNCTION public.append_generation_run_event_idempotent(
  uuid, uuid, text, text, bigint, bigint, bigint, bigint, bigint, text, text, bigint, bigint
) IS 'Service-role idempotent telemetry append boundary. Reuses a source event identity within one generation run and retains the newest 128 events.';

REVOKE ALL ON FUNCTION public.append_generation_run_event_idempotent(
  uuid, uuid, text, text, bigint, bigint, bigint, bigint, bigint, text, text, bigint, bigint
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.append_generation_run_event_idempotent(
  uuid, uuid, text, text, bigint, bigint, bigint, bigint, bigint, text, text, bigint, bigint
) FROM anon;
REVOKE ALL ON FUNCTION public.append_generation_run_event_idempotent(
  uuid, uuid, text, text, bigint, bigint, bigint, bigint, bigint, text, text, bigint, bigint
) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.append_generation_run_event_idempotent(
  uuid, uuid, text, text, bigint, bigint, bigint, bigint, bigint, text, text, bigint, bigint
) TO service_role;
GRANT EXECUTE ON FUNCTION public.append_generation_run_event_idempotent(
  uuid, uuid, text, text, bigint, bigint, bigint, bigint, bigint, text, text, bigint, bigint
) TO postgres;
