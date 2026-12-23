-- Audit sealing after a restore (found in the clean-server rehearsal,
-- 2026-12-16). audit_seal_state.horizon_xid is a transaction id of the
-- cluster that wrote it. A backup restored into a new cluster carries the old
-- value while the new cluster counts from the start, so
-- "horizon_xid <= xmin" stayed false and nothing was sealed until the new
-- counter passed the old one. Same function, plus: a horizon in the future
-- is discarded and a new one recorded (the next run seals up to it).

CREATE OR REPLACE FUNCTION "audit_seal"(batch integer)
  RETURNS TABLE (sealed integer, last_seq bigint, last_hash bytea)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  zero bytea := decode(repeat('00', 32), 'hex');
  prev bytea;
  from_seq bigint;
  upto bigint := NULL;
  st "audit_seal_state";
  has_state boolean;
  r "audit_logs";
  n integer := 0;
BEGIN
  IF batch IS NULL OR batch < 1 OR batch > 50000 THEN
    RAISE EXCEPTION 'batch must be between 1 and 50000';
  END IF;
  -- One sealer at a time; a second caller waits for the first to finish.
  PERFORM pg_advisory_xact_lock(7302001);

  SELECT a.seq, a.chain_hash INTO from_seq, prev
    FROM "audit_logs" a WHERE a.chain_hash IS NOT NULL ORDER BY a.seq DESC LIMIT 1;
  IF prev IS NULL THEN
    prev := zero;
    from_seq := 0;
  END IF;

  SELECT * INTO st FROM "audit_seal_state" WHERE id = 1;
  has_state := FOUND;
  -- A horizon past the current xmax cannot come from this cluster: the state
  -- was restored from a dump of another one (transaction ids start over in a
  -- new cluster). Waiting for it would stop sealing until the counter caught
  -- up, which after a production restore can be months. Start a new one.
  IF has_state AND st.horizon_xid > pg_snapshot_xmax(pg_current_snapshot())::text::bigint THEN
    has_state := false;
  END IF;
  IF has_state AND st.horizon_xid <= pg_snapshot_xmin(pg_current_snapshot())::text::bigint THEN
    upto := st.horizon_seq;
  END IF;

  IF upto IS NOT NULL THEN
    PERFORM set_config('tayyar.audit_sealing', 'on', true);
    FOR r IN
      SELECT * FROM "audit_logs" a
       WHERE a.seq > from_seq AND a.seq <= upto AND a.chain_hash IS NULL
       ORDER BY a.seq
       LIMIT batch
    LOOP
      prev := sha256(prev || convert_to("audit_canonical"(r), 'UTF8'));
      UPDATE "audit_logs" SET chain_hash = prev, sealed_at = now() WHERE seq = r.seq;
      n := n + 1;
      from_seq := r.seq;
    END LOOP;
    PERFORM set_config('tayyar.audit_sealing', 'off', true);
  END IF;

  -- A new horizon once the previous one is used up (or there was none).
  IF NOT has_state OR (upto IS NOT NULL AND n < batch) THEN
    INSERT INTO "audit_seal_state" (id, horizon_seq, horizon_xid)
    VALUES (1, (SELECT last_value FROM "audit_logs_seq_seq"), pg_snapshot_xmax(pg_current_snapshot())::text::bigint)
    ON CONFLICT (id) DO UPDATE SET horizon_seq = EXCLUDED.horizon_seq, horizon_xid = EXCLUDED.horizon_xid;
  END IF;

  sealed := n;
  last_seq := CASE WHEN prev = zero THEN NULL ELSE from_seq END;
  last_hash := CASE WHEN prev = zero THEN NULL ELSE prev END;
  RETURN NEXT;
END
$$;

REVOKE ALL ON FUNCTION "audit_seal"(integer) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tayyar_app') THEN
    GRANT EXECUTE ON FUNCTION "audit_seal"(integer) TO tayyar_app;
  END IF;
END
$$;
