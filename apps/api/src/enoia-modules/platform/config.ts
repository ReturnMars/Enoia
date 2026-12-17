import { isIPv6 } from "node:net";
import { z } from "zod";

// Kaneo accepts loopback addresses and an optional /api path.
const publicUrl = z
  .url({ protocol: /^https?$/ })
  .pipe(
    z.string().refine((value) => {
      const url = new URL(value);
      return !url.username && !url.password && !url.search && !url.hash;
    }),
  )
  .or(z.literal(""))
  .optional();

const port = z
  .string()
  .regex(/^\d{1,5}$/)
  .transform(Number)
  .pipe(z.int().min(1).max(65535));

const startupSchema = z.object({
  KANEO_PORT: port.default(1337),
  KANEO_HOST: z.union([z.hostname(), z.ipv4(), z.ipv6()]).optional(),
  KANEO_API_URL: publicUrl,
  KANEO_CLIENT_URL: publicUrl,
});

// POSTGRES_HOST is interpolated into the URL authority by Kaneo. IPv6
// literals require brackets here; local container names may use underscores.
const databaseHost = z
  .string()
  .refine(
    (host) =>
      /^[\w-]+(?:\.[\w-]+)*\.?$/.test(host) ||
      (/^\[[\da-f:.]+\]$/i.test(host) && isIPv6(host.slice(1, -1))),
  );

const explicitDatabase = startupSchema.extend({
  DATABASE_URL: z.string().refine((value) => {
    // PostgreSQL is a non-special URL scheme. Without "//" the URL parser
    // can treat credentials as a pathname, which Kaneo logs as the database.
    const url = URL.parse(value);
    if (
      !url ||
      !/^postgres(?:ql)?:\/\//i.test(value) ||
      !/^\/?[^/@]*$/.test(url.pathname)
    ) {
      return false;
    }
    // pg accepts both ?host=/tmp and an encoded socket directory in the authority.
    let host;
    try {
      host =
        url.searchParams.getAll("host").at(-1) ||
        decodeURIComponent(url.hostname);
    } catch {
      return false;
    }
    const selectedPort = url.searchParams.getAll("port").at(-1) || url.port;
    return (
      (host.startsWith("/") ||
        isIPv6(host) ||
        databaseHost.safeParse(host).success) &&
      (!selectedPort || port.safeParse(selectedPort).success)
    );
  }),
});

const derivedDatabase = startupSchema.extend({
  POSTGRES_HOST: databaseHost.or(z.literal("")).optional(),
  POSTGRES_PORT: port.or(z.literal("")).optional(),
});

export function readPlatformConfig(env: NodeJS.ProcessEnv) {
  // Preserve the resolver's priority and leave secret files and defaults to it.
  const schema = env.DATABASE_URL ? explicitDatabase : derivedDatabase;
  const result = schema.safeParse(env);
  if (!result.success) {
    // Zod diagnostics can contain the input, including database credentials.
    const fields = result.error.issues.map((issue) => issue.path[0]);
    throw new Error(
      `Invalid API configuration: ${[...new Set(fields)].join(", ")}`,
    );
  }
  return { port: result.data.KANEO_PORT, hostname: result.data.KANEO_HOST };
}
