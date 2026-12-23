-- Phase 9: audit sealing (ADR-049) and maintenance runs (ADR-050).

-- CreateTable
CREATE TABLE "maintenance_runs" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),
    "triggered_by_id" UUID,
    "summary" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "maintenance_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_runs_kind_started_at_idx" ON "maintenance_runs"("kind", "started_at" DESC);

-- AddForeignKey
ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_triggered_by_id_fkey" FOREIGN KEY ("triggered_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_kind_check"
  CHECK ("kind" IN ('backup', 'restore', 'reconcile', 'audit_verify'));
ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_status_check"
  CHECK ("status" IN ('RUNNING', 'SUCCEEDED', 'FAILED'));
ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_finished_check"
  CHECK (("status" = 'RUNNING') = ("finished_at" IS NULL));

-- ---------------------------------------------------------------------------
-- Audit hash chain (ADR-049).
--
-- chain_hash(n) = sha256(chain_hash(n-1) || canonical(n)), the first row's
-- predecessor being 32 zero bytes. canonical(n) is the jsonb text of every
-- column but the seal itself; jsonb writes keys in a fixed order, so the same
-- row always gives the same text.

CREATE FUNCTION "audit_canonical"(r "audit_logs") RETURNS text
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'seq', r.seq,
    'id', r.id,
    'occurred_at', to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'actor_id', r.actor_id,
    'actor_username', r.actor_username,
    'actor_type', r.actor_type::text,
    'admin_override', r.admin_override,
    'action', r.action,
    'target_type', r.target_type,
    'target_id', r.target_id,
    'namespace_id', r.namespace_id,
    'repository_id', r.repository_id,
    'ip', r.ip::text,
    'user_agent', r.user_agent,
    'request_id', r.request_id,
    'metadata', r.metadata
  )::text
$$;

-- The append-only trigger now lets exactly one thing through: audit_seal()
-- writing chain_hash and sealed_at, once, on a row whose other columns stay
-- as they were. The flag is transaction-local and only the function sets it;
-- tayyar_app has no UPDATE grant on the table at all.
CREATE OR REPLACE FUNCTION "audit_logs_append_only"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_setting('tayyar.audit_sealing', true) = 'on'
     AND OLD.chain_hash IS NULL
     AND NEW.chain_hash IS NOT NULL
     AND NEW.sealed_at IS NOT NULL
     AND (to_jsonb(NEW) - 'chain_hash' - 'sealed_at') = (to_jsonb(OLD) - 'chain_hash' - 'sealed_at')
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

-- Seals unsealed rows after the newest sealed one, in seq order, that are at
-- least min_age old (room for transactions still open with a lower seq).
-- Runs as its owner (tayyar_migrator); the caller cannot choose any value.
CREATE FUNCTION "audit_seal"(batch integer, min_age interval DEFAULT interval '2 minutes')
  RETURNS TABLE (sealed integer, last_seq bigint, last_hash bytea)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  prev bytea;
  from_seq bigint;
  r "audit_logs";
  n integer := 0;
BEGIN
  IF batch IS NULL OR batch < 1 OR batch > 50000 THEN
    RAISE EXCEPTION 'batch must be between 1 and 50000';
  END IF;
  IF min_age IS NULL OR min_age < interval '0' THEN
    min_age := interval '0';
  END IF;
  -- One sealer at a time; a second caller waits for the first to finish.
  PERFORM pg_advisory_xact_lock(7302001);

  SELECT a.seq, a.chain_hash INTO from_seq, prev
    FROM "audit_logs" a WHERE a.chain_hash IS NOT NULL ORDER BY a.seq DESC LIMIT 1;
  IF prev IS NULL THEN
    prev := decode(repeat('00', 32), 'hex');
    from_seq := 0;
  END IF;

  PERFORM set_config('tayyar.audit_sealing', 'on', true);
  FOR r IN
    SELECT * FROM "audit_logs" a
     WHERE a.seq > from_seq AND a.chain_hash IS NULL AND a.occurred_at <= now() - min_age
     ORDER BY a.seq
     LIMIT batch
  LOOP
    prev := sha256(prev || convert_to("audit_canonical"(r), 'UTF8'));
    UPDATE "audit_logs" SET chain_hash = prev, sealed_at = now() WHERE seq = r.seq;
    n := n + 1;
    from_seq := r.seq;
  END LOOP;
  PERFORM set_config('tayyar.audit_sealing', 'off', true);

  sealed := n;
  last_seq := CASE WHEN prev = decode(repeat('00', 32), 'hex') THEN NULL ELSE from_seq END;
  last_hash := CASE WHEN last_seq IS NULL THEN NULL ELSE prev END;
  RETURN NEXT;
END
$$;

-- Recomputes the chain over every sealed row. Read only, runs as the caller.
--   first_bad_seq/reason: the first row whose hash does not follow, or a
--   sealed row after an unsealed gap is impossible by construction, so a
--   mismatch means a changed, inserted or deleted row.
--   late: unsealed rows below the newest sealed seq (a row inserted late or
--   tampered in).
CREATE FUNCTION "audit_verify"()
  RETURNS TABLE (checked bigint, last_seq bigint, last_hash bytea, first_bad_seq bigint, reason text, late bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = public, pg_temp
AS $$
DECLARE
  prev bytea := decode(repeat('00', 32), 'hex');
  expected bytea;
  r "audit_logs";
BEGIN
  checked := 0;
  first_bad_seq := NULL;
  reason := NULL;
  last_seq := NULL;
  last_hash := NULL;
  FOR r IN SELECT * FROM "audit_logs" a WHERE a.chain_hash IS NOT NULL ORDER BY a.seq LOOP
    expected := sha256(prev || convert_to("audit_canonical"(r), 'UTF8'));
    IF r.chain_hash IS DISTINCT FROM expected THEN
      first_bad_seq := r.seq;
      reason := 'hash_mismatch';
      EXIT;
    END IF;
    prev := r.chain_hash;
    checked := checked + 1;
    last_seq := r.seq;
    last_hash := r.chain_hash;
  END LOOP;
  SELECT count(*) INTO late FROM "audit_logs" a
   WHERE a.chain_hash IS NULL
     AND a.seq < (SELECT max(b.seq) FROM "audit_logs" b WHERE b.chain_hash IS NOT NULL);
  RETURN NEXT;
END
$$;

-- Functions are executable by PUBLIC by default; only the application may
-- call these. (Guarded: the shadow database has no tayyar_app role.)
REVOKE ALL ON FUNCTION "audit_seal"(integer, interval) FROM PUBLIC;
REVOKE ALL ON FUNCTION "audit_verify"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "audit_canonical"("audit_logs") FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tayyar_app') THEN
    GRANT EXECUTE ON FUNCTION "audit_seal"(integer, interval) TO tayyar_app;
    GRANT EXECUTE ON FUNCTION "audit_verify"() TO tayyar_app;
    GRANT EXECUTE ON FUNCTION "audit_canonical"("audit_logs") TO tayyar_app;
  END IF;
END
$$;
