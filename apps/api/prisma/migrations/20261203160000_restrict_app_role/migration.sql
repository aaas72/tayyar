-- The application role must not read or rewrite the migration history
-- (ADR-028). Default privileges grant tayyar_app DML on every table the
-- migrator creates, so revoke it here. The table does not exist in the
-- shadow database, hence the guard.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._prisma_migrations FROM tayyar_app;
  END IF;
END
$$;
