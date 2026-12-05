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

    if (typeof sdp !== "string" || sdp.length === 0 || sdp.length > 48_000) {
      return null;
    }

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
    if (
      typeof candidate.candidate !== "string" ||
      candidate.candidate.length === 0 ||
      candidate.candidate.length > 8_192
    ) return null;

    const normalized: Record<string, unknown> = {
      type: "candidate",
      candidate: { candidate: candidate.candidate },
    };

    if (candidate.sdpMid !== undefined && candidate.sdpMid !== null) {
      if (typeof candidate.sdpMid !== "string" || candidate.sdpMid.length > 256) {
        return null;
      }
      (normalized.candidate as Record<string, unknown>).sdpMid = candidate.sdpMid;
    }

    if (candidate.sdpMLineIndex !== undefined && candidate.sdpMLineIndex !== null) {
      if (
        typeof candidate.sdpMLineIndex !== "number" ||
        !Number.isInteger(candidate.sdpMLineIndex) ||
        candidate.sdpMLineIndex < 0 ||
        candidate.sdpMLineIndex > 255
      ) return null;
      (normalized.candidate as Record<string, unknown>).sdpMLineIndex =
        candidate.sdpMLineIndex;
    }

    return normalized;
  }

  if (data.type === "screen-frame-chunk") {
    if (
      typeof data.kind !== "string" || !["FRAME", "SCREENSHOT"].includes(data.kind) ||
      typeof data.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(data.id) ||
      typeof data.index !== "number" || !Number.isInteger(data.index) || data.index < 0 || data.index > 255 ||
      typeof data.count !== "number" || !Number.isInteger(data.count) || data.count < 1 || data.count > 256 ||
      data.index >= data.count || typeof data.data !== "string" || data.data.length < 1 || data.data.length > 8000 ||
      !/^[A-Za-z0-9+/=]+$/.test(data.data)
    ) return null;
    return { type: "screen-frame-chunk", kind: data.kind, id: data.id, index: data.index, count: data.count, data: data.data };
  }

  if (data.type === "camera-session-request" || data.type === "camera-session-stop") {
    if (typeof data.requestId !== "string" || !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId)) return null;
    return { type: data.type, requestId: data.requestId };
  }

  if (data.type === "camera-switch") {
    if (
      typeof data.requestId !== "string" ||
      !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId) ||
      (data.facing !== "user" && data.facing !== "environment")
    ) return null;
    return { type: "camera-switch", requestId: data.requestId, facing: data.facing };
  }

  if (data.type === "camera-zoom") {
    if (
      typeof data.requestId !== "string" ||
      !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId) ||
      typeof data.zoom !== "number" ||
      !Number.isFinite(data.zoom) ||
      data.zoom < 1 ||
      data.zoom > 10
    ) return null;
    return { type: "camera-zoom", requestId: data.requestId, zoom: data.zoom };
  }

  if (data.type === "camera-session-status") {
    const allowed = ["consent-required", "started", "stopped", "denied", "unsupported", "error"];
    if (
      typeof data.requestId !== "string" ||
      !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId) ||
      typeof data.status !== "string" ||
      !allowed.includes(data.status)
    ) return null;
    const normalized: Record<string, unknown> = {
      type: "camera-session-status",
      requestId: data.requestId,
      status: data.status,
    };
    if (typeof data.message === "string") normalized.message = data.message.slice(0, 240);
    if (typeof data.minZoom === "number" && Number.isFinite(data.minZoom)) normalized.minZoom = Math.max(1, Math.min(10, data.minZoom));
    if (typeof data.maxZoom === "number" && Number.isFinite(data.maxZoom)) normalized.maxZoom = Math.max(1, Math.min(10, data.maxZoom));
    return normalized;
  }

  if (data.type === "screen-share-request" || data.type === "screen-share-stop") {
    if (typeof data.requestId !== "string" || !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId)) return null;
    return { type: data.type, requestId: data.requestId };
  }

  if (data.type === "screen-share-status") {
    const allowed = ["consent-required", "started", "stopped", "denied", "unsupported", "error"];
    if (
      typeof data.requestId !== "string" ||
      !/^[A-Za-z0-9_-]{12,80}$/.test(data.requestId) ||
      typeof data.status !== "string" ||
      !allowed.includes(data.status)
    ) return null;
    return { type: "screen-share-status", requestId: data.requestId, status: data.status };
  }

  return null;
}
