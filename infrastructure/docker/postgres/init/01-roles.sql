-- Least-privileged database roles (ADR-028, docs/architecture/DATABASE_DESIGN.md §3.2).
--
-- Runs once, as the bootstrap superuser (POSTGRES_USER), when the data volume
-- is empty (docker-entrypoint-initdb.d). The application never connects as
-- the superuser.
--
--   tayyar_migrator  owns the schema, runs DDL         (MIGRATION_DATABASE_URL)
--   tayyar_app       DML only, no DDL, no CREATE        (DATABASE_URL)
--
-- Passwords come from the container environment through psql's \getenv (or
-- from the files named there), so they are never interpolated by a shell. :'var' quotes them as SQL literals.

\set ON_ERROR_STOP on

\getenv migrator_password TAYYAR_MIGRATOR_PASSWORD
\getenv app_password TAYYAR_APP_PASSWORD
-- Production and staging pass the passwords as secret files instead
-- (ADR-056 §4). The server reads them; init runs as the superuser.
\getenv migrator_password_file TAYYAR_MIGRATOR_PASSWORD_FILE
\getenv app_password_file TAYYAR_APP_PASSWORD_FILE
\if :{?migrator_password_file}
  SELECT btrim(pg_read_file(:'migrator_password_file'), E' \t\r\n') AS migrator_password \gset
\endif
\if :{?app_password_file}
  SELECT btrim(pg_read_file(:'app_password_file'), E' \t\r\n') AS app_password \gset
\endif
\getenv shadow_db TAYYAR_SHADOW_DB

\if :{?migrator_password}
\else
  \warn 'TAYYAR_MIGRATOR_PASSWORD is not set'
  \quit 1
\endif
\if :{?app_password}
\else
  \warn 'TAYYAR_APP_PASSWORD is not set'
  \quit 1
\endif

SELECT current_database() AS main_db \gset

-- Roles ---------------------------------------------------------------------
CREATE ROLE tayyar_migrator LOGIN PASSWORD :'migrator_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayyar_app LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- Runaway queries and abandoned transactions must not hold locks forever.
ALTER ROLE tayyar_app SET statement_timeout = '30s';
ALTER ROLE tayyar_app SET idle_in_transaction_session_timeout = '60s';

-- Database ------------------------------------------------------------------
REVOKE ALL ON DATABASE :"main_db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"main_db" TO tayyar_app;
-- CREATE lets the migrator recreate the schema on `prisma migrate reset`.
GRANT CONNECT, CREATE ON DATABASE :"main_db" TO tayyar_migrator;

-- Schema --------------------------------------------------------------------
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO tayyar_migrator;
GRANT USAGE ON SCHEMA public TO tayyar_app;

-- Everything tayyar_migrator creates later (tables, sequences, also a recreated
-- schema) is usable by tayyar_app. Not scoped to a schema on purpose, so the
-- grants survive `DROP SCHEMA public; CREATE SCHEMA public` during a reset.
-- Tables that must be stricter (audit_logs: INSERT/SELECT only,
-- _prisma_migrations: no access) are restricted in their migration.
ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator
  GRANT USAGE ON SCHEMAS TO tayyar_app;
ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tayyar_app;
ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator
  GRANT USAGE, SELECT ON SEQUENCES TO tayyar_app;

-- Shadow database for `prisma migrate dev` (development only) ---------------
-- Created only when TAYYAR_SHADOW_DB is set (docker-compose.dev.yml). The
-- migrator owns it, so it needs no CREATEDB.
\if :{?shadow_db}
  SELECT :'shadow_db' <> '' AS create_shadow \gset
\else
  \set create_shadow false
\endif
\if :create_shadow
  CREATE DATABASE :"shadow_db" OWNER tayyar_migrator;
  REVOKE ALL ON DATABASE :"shadow_db" FROM PUBLIC;
\endif
