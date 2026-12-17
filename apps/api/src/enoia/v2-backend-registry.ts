import type { RuntimeV2Scheduler } from "@enoia/runtime-scheduler";
import type { backendProfilesTable } from "../database/enoia-v2-schema";
import type { EnoiaTransaction as Tx } from "./guards";
import type {
  RoleExecutionBackend,
  BackendKind,
  AcpIsolationProof,
  AttemptRef,
} from "./v2-backend-contract";
import { DirectApiBackend } from "./v2-backend-direct-api";
import { bad } from "./v2-command-common";

export type Profile = typeof backendProfilesTable.$inferSelect;
interface AcpRuntime extends RoleExecutionBackend {
  kind: "acp_runtime";
  select(tx: Tx, profile: Profile): Promise<ReturnType<RuntimeV2Scheduler["select"]>>;
  verifyIsolation(
    tx: Tx,
    ref: AttemptRef,
    proof: AcpIsolationProof,
    subjectRevisionId: string,
  ): Promise<boolean>;
}

const direct = new DirectApiBackend();
let acp: AcpRuntime | undefined;

export function registerAcpRuntime(runtime: AcpRuntime) {
  acp = runtime;
}
export function executionBackend(kind: BackendKind): RoleExecutionBackend {
  if (kind === "direct_llm_api") return direct;
  if (!acp) throw bad(409, "RUNNER_V2_UNAVAILABLE");
  return acp;
}
export function sweepDirectAttempts() {
  return direct.sweepExpired();
}
export async function selectRuntime(tx: Tx, p: Profile) {
  return acp ? acp.select(tx, p) : { reason: "RUNNER_V2_UNAVAILABLE" } as const;
}
export async function unavailableReason(tx: Tx, p: Profile) {
  if (p.disabledAt) return "BACKEND_DISABLED";
  if (p.kind === "direct_llm_api") return null;
  return (await selectRuntime(tx, p)).reason ?? null;
}
export async function verifyAcpIsolation(
  tx: Tx,
  ref: AttemptRef,
  proof: AcpIsolationProof,
  subject: string,
) {
  return !!acp && (await acp.verifyIsolation(tx, ref, proof, subject));
}
