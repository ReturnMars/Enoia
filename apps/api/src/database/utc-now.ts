import { sql } from "drizzle-orm";

export const utcNow = sql`(now() AT TIME ZONE 'utc')`;
