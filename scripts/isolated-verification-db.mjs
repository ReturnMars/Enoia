import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { requireLocalDatabaseUrl } from "./local-db-target.mjs";

const requireApi = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { Pool } = requireApi("pg");
const { drizzle } = requireApi("drizzle-orm/node-postgres");
const { migrate } = requireApi("drizzle-orm/node-postgres/migrator");
const migrationsFolder = fileURLToPath(new URL("../apps/api/drizzle", import.meta.url));
const admin = input => execFileSync("docker", ["exec", "-i", "enoia-dev-postgres", "psql", "-X", "-w", "-q", "-v", "ON_ERROR_STOP=1", "-U", "enoia", "-d", "postgres"],
  { input, stdio: ["pipe", "ignore", "ignore"], timeout: 15_000 });

export async function withVerificationDatabase(callback) {
  const name = `enoia_v6_${randomBytes(8).toString("hex")}`;
  const secret = randomBytes(24).toString("hex");
  const url = requireLocalDatabaseUrl(`postgresql://${name}:${secret}@127.0.0.1:15432/${name}`, { verificationOnly: true });
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 3000, statement_timeout: 6000 });
  try {
    admin(`CREATE ROLE ${name} LOGIN PASSWORD '${secret}';\nCREATE DATABASE ${name} OWNER ${name} TEMPLATE template0;\n`);
    await migrate(drizzle(pool), { migrationsFolder });
    return await callback(url, pool);
  } finally {
    try { await pool.end(); } finally {
      try { admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE);`); }
      finally { admin(`DROP ROLE IF EXISTS ${name};`); }
    }
  }
}

if (process.argv[1] === import.meta.filename) {
  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error("Missing verification command");
  const invoke = url => execFileSync(command, args, { env: { ...process.env, DATABASE_URL: url }, stdio: "inherit", timeout: 180_000 });
  try {
    const supplied = process.env.DATABASE_URL;
    if (supplied && /\/enoia_v[456]_[a-f0-9]{16}$/.test(supplied)) invoke(requireLocalDatabaseUrl(supplied, { verificationOnly: true }));
    else await withVerificationDatabase(invoke);
  } catch { console.error("Isolated database verification failed"); process.exitCode = 1; }
}
