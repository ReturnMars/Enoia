export const MAX_FRAME_BYTES = 262_144;

export class ProtocolFrameError extends Error {
  readonly code: "FRAME_TOO_LARGE" | "INVALID_JSON" | "INVALID_FRAME";
  constructor(code: ProtocolFrameError["code"]) {
    super(code);
    this.code = code;
    this.name = "ProtocolFrameError";
  }
}
