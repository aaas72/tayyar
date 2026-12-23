// Entry point of the `migrate` image target (Phase 10, ADR-056 §5): applies
// the Prisma migrations as the schema owner and exits. The URL comes from a
// secret file; it is handed to the Prisma CLI through the environment, never
// argv, and never printed.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const file = process.env.MIGRATION_DATABASE_URL_FILE;
if (!file) {
  console.error("migrate: MIGRATION_DATABASE_URL_FILE is not set");
  process.exit(2);
}
let url;
try {
  url = readFileSync(file, "utf8").trim();
} catch {
  console.error("migrate: MIGRATION_DATABASE_URL_FILE cannot be read");
  process.exit(2);
}
const r = spawnSync("node_modules/.bin/prisma", ["migrate", "deploy"], {
  stdio: "inherit",
  env: { PATH: process.env.PATH, HOME: "/tmp", CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1", MIGRATION_DATABASE_URL: url },
});
process.exit(r.status ?? 1);
