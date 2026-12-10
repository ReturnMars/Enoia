import type { backendProfilesTable } from "../database/orbyt-v2-schema";
import type { OrbytTransaction as Tx } from "./guards";
import type {
  RoleExecutionBackend,
  BackendKind,
  AcpIsolationProof,
  AttemptRef,
} from "./v2-backend-contract";
import { DirectApiBackend } from "./v2-backend-direct-api";
import { settleNodeAttempt } from "./v2-workflow-runner";
import { bad } from "./v2-command-common";
export type Profile = typeof backendProfilesTable.$inferSelect;
const providers = new Map<BackendKind, RoleExecutionBackend>();
let acpReadiness:
  ((tx: Tx, profile: Profile) => Promise<string | null>) | undefined;
type VerifyAcpIsolation = (
  tx: Tx,
  ref: AttemptRef,
  proof: AcpIsolationProof,
  subjectRevisionId: string,
) => Promise<boolean>;
let verifyAcp: VerifyAcpIsolation | undefined;
export async function verifyAcpIsolation(
  tx: Tx,
  ref: AttemptRef,
  proof: AcpIsolationProof,
  subject: string,
) {
  return !!verifyAcp && (await verifyAcp(tx, ref, proof, subject));
}
export function registerAcpRuntime(
  backend: RoleExecutionBackend,
  readiness: (tx: Tx, profile: Profile) => Promise<string | null>,
  verifyIsolation: VerifyAcpIsolation,
) {
  if (backend.kind !== "acp_runtime")
    throw Error("Expected ACP Runtime provider");
  providers.set(backend.kind, backend);
  acpReadiness = readiness;
  verifyAcp = verifyIsolation;
}
export function executionBackend(kind: BackendKind) {
  if (kind === "direct_llm_api" && !providers.has(kind))
    providers.set(
      kind,
      new DirectApiBackend(async (r, result) => {
        await settleNodeAttempt(r, result);
      }),
    );
  const backend = providers.get(kind);
  if (!backend) throw bad(409, "RUNNER_V2_UNAVAILABLE");
  return backend;
}
export async function sweepDirectAttempts() {
  const backend = executionBackend("direct_llm_api");
  if (backend instanceof DirectApiBackend) await backend.sweepExpired();
}
export async function unavailableReason(tx: Tx, p: Profile) {
  if (p.disabledAt) return "BACKEND_DISABLED";
  if (p.kind === "direct_llm_api") return null;
  return acpReadiness ? acpReadiness(tx, p) : "RUNNER_V2_UNAVAILABLE";
}
