export function validateSignalingMessage(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const data = value as Record<string, unknown>;
  if (data.type === "offer" || data.type === "answer") {
    const rawSdp = data.sdp;
    const sdp = typeof rawSdp === "string"
      ? rawSdp
      : rawSdp && typeof rawSdp === "object" && !Array.isArray(rawSdp)
        ? (rawSdp as Record<string, unknown>).sdp
        : null;

    if (typeof sdp !== "string" || sdp.length === 0 || sdp.length > 48_000) return null;
    return { type: data.type, sdp };
  }

  if (data.type === "candidate") {
    const raw = data.candidate;
    if (typeof raw === "string") {
      if (raw.length === 0 || raw.length > 8_192) return null;
      return { type: "candidate", candidate: raw };
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const candidate = raw as Record<string, unknown>;
    if (typeof candidate.candidate !== "string" || candidate.candidate.length === 0 || candidate.candidate.length > 8_192) return null;
    const normalized: Record<string, unknown> = { type: "candidate", candidate: { candidate: candidate.candidate } };
    if (candidate.sdpMid !== undefined && candidate.sdpMid !== null) {
      if (typeof candidate.sdpMid !== "string" || candidate.sdpMid.length > 256) return null;
      (normalized.candidate as Record<string, unknown>).sdpMid = candidate.sdpMid;
    }
    if (candidate.sdpMLineIndex !== undefined && candidate.sdpMLineIndex !== null) {
      if (typeof candidate.sdpMLineIndex !== "number" || !Number.isInteger(candidate.sdpMLineIndex) || candidate.sdpMLineIndex < 0 || candidate.sdpMLineIndex > 255) return null;
      (normalized.candidate as Record<string, unknown>).sdpMLineIndex = candidate.sdpMLineIndex;
    }
    return normalized;
  }

  const requestTypes = new Set(["screen-share-request", "screen-share-stop", "camera-start", "camera-stop"]);
  if (requestTypes.has(String(data.type))) {
    if (typeof data.requestId !== "string" || !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId)) return null;
    return { type: data.type, requestId: data.requestId };
  }

  if (data.type === "screen-share-status" || data.type === "camera-status") {
    const allowed = [
      "consent-required",
      "permission-required",
      "background-restricted",
      "service-not-running",
      "camera-busy",
      "started",
      "stopped",
      "denied",
      "unsupported",
      "error",
    ];
    if (
      typeof data.requestId !== "string" ||
      !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId) ||
      typeof data.status !== "string" ||
      !allowed.includes(data.status)
    ) return null;
    const result: Record<string, unknown> = { type: data.type, requestId: data.requestId, status: data.status };
    if (data.message !== undefined) {
      if (typeof data.message !== "string" || data.message.length > 500) return null;
      result.message = data.message;
    }
    return result;
  }

  return null;
}
