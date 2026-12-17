import type { Context } from "hono";
import type { ApiEnvironment } from "../../api-environment";
import {
  type deliveryCommands,
  invokePhaseACommand,
} from "../../enoia/v2-command-gateway";
import { principal } from "../../enoia/v2-routes";

// The registered command chooses its tier. Identity comes exclusively from
// authenticated API context, never the command body or a caller-supplied tier.
export function invokePlatformCommand(
  c: Context<ApiEnvironment>,
  command: keyof typeof deliveryCommands,
  body: unknown,
) {
  return invokePhaseACommand(command, body, principal(c));
}
