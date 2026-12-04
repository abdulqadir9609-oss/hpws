import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

type PendingDevice = {
  installId: string;
  label: string;
  createdAt: number;
};

type Device = {
  deviceId: string;
  label: string;
  createdAt: number;
  lastSeen: number | null;
  revoked: boolean;
  online?: boolean;
};

type ApiError = { error?: string };

type MediaItem = {
  key: string;
  size: number;
  uploadedAt: string;
  etag: string;
  category: string;
  fileName: string;
  contentType: string;
};

const API_BASE = "";

async function api<T>(
  path: string,
  token?: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(`${API_BASE}/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({})) as T & ApiError;
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function dateLabel(value: number | null): string {
  if (!value) return "Never connected";
  return new Date(value).toLocaleString();
}

function App() {
  const [token, setToken] = useState(() => {
    try { return sessionStorage.getItem("hp-admin-session") || ""; }
    catch { return ""; }
  });
  const [secret, setSecret] = useState("");
  const [pending, setPending] = useState<PendingDevice[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mediaDeviceId, setMediaDeviceId] = useState("");
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [playingMedia, setPlayingMedia] = useState<{ key: string; url: string; contentType: string; fileName: string } | null>(null);
  const [screenDeviceId, setScreenDeviceId] = useState("");
  const [screenStatus, setScreenStatus] = useState("idle");
  const [screenMessage, setScreenMessage] = useState("");
  const [screenImage, setScreenImage] = useState("");
  const screenSocket = useRef<WebSocket | null>(null);
  const screenRequestId = useRef("");
  const screenChunks = useRef<Map<string, { kind: string; count: number; parts: string[] }>>(new Map());

  const refresh = useCallback(async () => {
    if (!token) return;
    setBusy(true);
    setError("");
    try {
      const [pendingResult, deviceResult] = await Promise.all([
        api<{ devices: PendingDevice[] }>("devices/pending", token),
        api<{ devices: Device[] }>("devices", token),
      ]);
      setPending(pendingResult.devices);
      setDevices(deviceResult.devices);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unable to load devices";
      setError(message);
      if (message.toLowerCase().includes("unauthorized")) {
        setToken("");
        try { sessionStorage.removeItem("hp-admin-session"); } catch {}
      }
    } finally {
      setBusy(false);
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 20000);
    return () => window.clearInterval(timer);
  }, [token, refresh]);

  async function loadMedia(deviceId: string) {
    if (!deviceId) return;
    setMediaBusy(true);
    setMediaError("");
    setPlayingMedia(null);
    try {
      const result = await api<{ media: MediaItem[] }>(
        `media?deviceId=${encodeURIComponent(deviceId)}`, token,
      );
      setMediaItems(result.media || []);
      setMediaDeviceId(deviceId);
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : "Unable to load recordings");
      setMediaItems([]);
    } finally {
      setMediaBusy(false);
    }
  }

  async function playMedia(item: MediaItem) {
    setMediaBusy(true);
    setMediaError("");
    try {
      const result = await api<{ url: string }>("media/access", token, {
        deviceId: mediaDeviceId,
        key: item.key,
      });
      setPlayingMedia({
        key: item.key,
        url: new URL(result.url, window.location.origin).toString(),
        contentType: item.contentType,
        fileName: item.fileName,
      });
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : "Unable to open recording");
    } finally {
      setMediaBusy(false);
    }
  }

  function closeScreenSocket(sendStop = false) {
    const socket = screenSocket.current;
    if (socket && socket.readyState === WebSocket.OPEN && sendStop) {
      socket.send(JSON.stringify({ type: "screen-share-stop" }));
    }
    if (socket) {
      socket.close();
      screenSocket.current = null;
    }
  }

  async function requestScreenShare() {
    if (!screenDeviceId) {
      setScreenMessage("Select an authorized phone first.");
      return;
    }
    closeScreenSocket();
    screenRequestId.current = crypto.randomUUID();
    setScreenImage("");
    screenChunks.current.clear();
    setScreenStatus("connecting");
    setScreenMessage("Connecting securely to the selected phone…");
    try {
      const result = await api<{ ticket: string }>("ws-ticket/controller", token, { deviceId: screenDeviceId });
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${scheme}//${window.location.host}/ws?ticket=${encodeURIComponent(result.ticket)}`);
      screenSocket.current = socket;
      socket.onopen = () => {
        setScreenStatus("requesting");
        setScreenMessage("Connected. Sending the screen-sharing request…");
        socket.send(JSON.stringify({
          type: "screen-share-request",
          requestId: screenRequestId.current,
        }));
      };
      socket.onmessage = (event) => {
        try {
          if (typeof event.data === "string" && event.data.startsWith("HP_BEGIN|")) {
            const [, kind, id, rawCount] = event.data.split("|");
            const count = Number(rawCount);
            if ((kind !== "SCREENSHOT" && kind !== "FRAME") || !id || !Number.isInteger(count) || count < 1 || count > 4096) return;
            screenChunks.current.set(id, { kind, count, parts: new Array(count) });
            return;
          }
          if (typeof event.data === "string" && event.data.startsWith("HP_PART|")) {
            const [, id, rawIndex, payload] = event.data.split("|");
            const chunk = screenChunks.current.get(id);
            const index = Number(rawIndex);
            if (!chunk || !Number.isInteger(index) || index < 0 || index >= chunk.count || !payload) return;
            chunk.parts[index] = payload;
            if (chunk.parts.every((part) => typeof part === "string" && part.length > 0)) {
              const dataUrl = `data:image/jpeg;base64,${chunk.parts.join("")}`;
              if (chunk.kind === "SCREENSHOT") setScreenImage(dataUrl);
              screenChunks.current.delete(id);
            }
            return;
          }
          const message = JSON.parse(String(event.data)) as { type?: string; status?: string; message?: string; kind?: string; id?: string; index?: number; count?: number; data?: string };
          if (message.type === "screen-frame-chunk") {
            if (!message.id || (message.kind !== "SCREENSHOT" && message.kind !== "FRAME") ||
                !Number.isInteger(message.index) || !Number.isInteger(message.count) ||
                !message.data || message.data.length > 8000 || (message.count || 0) < 1 ||
                (message.count || 0) > 256 || (message.index || 0) < 0 ||
                (message.index || 0) >= (message.count || 0)) return;
            let chunk = screenChunks.current.get(message.id);
            if (!chunk) {
              if (screenChunks.current.size >= 4) {
                const oldest = screenChunks.current.keys().next().value;
                if (oldest) screenChunks.current.delete(oldest);
              }
              chunk = { kind: message.kind, count: message.count!, parts: new Array(message.count!) };
              screenChunks.current.set(message.id, chunk);
            }
            if (chunk.kind !== message.kind || chunk.count !== message.count) {
              screenChunks.current.delete(message.id);
              return;
            }
            chunk.parts[message.index!] = message.data;
            if (chunk.parts.every((part) => typeof part === "string" && part.length > 0)) {
              setScreenImage(`data:image/jpeg;base64,${chunk.parts.join("")}`);
              screenChunks.current.delete(message.id);
            }
            return;
          }
          if (message.type === "screen-share-status") {
            const status = message.status || "unknown";
            setScreenStatus(status);
            const descriptions: Record<string, string> = {
              "consent-required": "Open the phone app and approve Android’s screen-capture prompt.",
              started: "The phone reports that screen sharing has started. Waiting for the live video stream.",
              stopped: "Screen sharing has stopped.",
              denied: "Screen sharing was declined on the phone.",
              unsupported: "This phone app version does not support screen sharing yet.",
              error: message.message || "The phone reported a screen-sharing error.",
            };
            setScreenMessage(descriptions[status] || message.message || `Phone status: ${status}`);
          }
        } catch {
          setScreenMessage("Received an unreadable response from the phone.");
        }
      };
      socket.onerror = () => {
        setScreenStatus("error");
        setScreenMessage("Secure connection failed. Check that the phone is online.");
      };
      socket.onclose = () => {
        if (screenSocket.current === socket) screenSocket.current = null;
        setScreenStatus((current) => current === "stopped" ? current : "disconnected");
      };
    } catch (err) {
      setScreenStatus("error");
      setScreenMessage(err instanceof Error ? err.message : "Unable to request screen sharing.");
    }
  }

  function formatBytes(value: number): string {
    if (!Number.isFinite(value) || value < 0) return "Unknown size";
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ token: string }>("admin/session", undefined, { secret });
      setToken(result.token);
      try { sessionStorage.setItem("hp-admin-session", result.token); } catch {}
      setSecret("");
      setNotice("Administrator session started.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  async function decide(installId: string, action: "approve" | "reject") {
    const label = action === "approve" ? "approve this device" : "reject this registration";
    if (!window.confirm(`Are you sure you want to ${label}?`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ deviceId?: string }>(`devices/${action}`, token, { installId });
      setNotice(action === "approve"
        ? `Device approved: ${result.deviceId || "assigned"}`
        : "Device registration rejected.");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(deviceId: string) {
    if (!window.confirm(`Revoke access for ${deviceId}? Its active connection will be closed.`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ disconnectWarning?: boolean }>("devices/revoke", token, { deviceId });
      setNotice(result.disconnectWarning
        ? `${deviceId} is revoked. Disconnect retry has been scheduled.`
        : `${deviceId} has been revoked.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to revoke device");
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    setToken("");
    setPending([]);
    setDevices([]);
    setNotice("");
    setError("");
    try { sessionStorage.removeItem("hp-admin-session"); } catch {}
  }

  if (!token) {
    return (
      <main className="hp-shell">
        <section className="hp-login">
          <div className="hp-mark">HP</div>
          <p className="hp-eyebrow">SECURE DEVICE MANAGEMENT</p>
          <h1>HP Web Controller</h1>
          <p className="hp-muted">Sign in with your administrator secret to manage registered phones.</p>
          <form onSubmit={login} className="hp-form">
            <label htmlFor="admin-secret">Administrator secret</label>
            <input
              id="admin-secret"
              type="password"
              autoComplete="current-password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              required
              minLength={1}
              placeholder="Enter administrator secret"
            />
            <button type="submit" disabled={busy || !secret.trim()}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>
          {error && <p className="hp-alert hp-error" role="alert">{error}</p>}
          <p className="hp-footnote">Your administrator secret is sent only to this Worker over HTTPS and is not saved in this browser.</p>
        </section>
      </main>
    );
  }

  return (
    <main className="hp-shell">
      <header className="hp-header">
        <div className="hp-brand">
          <div className="hp-mark">HP</div>
          <div><p className="hp-eyebrow">SECURE DEVICE MANAGEMENT</p><h1>HP Web Controller</h1></div>
        </div>
        <div className="hp-header-actions">
          <button className="hp-button hp-secondary" onClick={() => void refresh()} disabled={busy}>
            {busy ? "Refreshing…" : "Refresh"}
          </button>
          <button className="hp-button hp-quiet" onClick={logout}>Sign out</button>
        </div>
      </header>

      {error && <p className="hp-alert hp-error" role="alert">{error}</p>}
      {notice && <p className="hp-alert hp-success" role="status">{notice}</p>}

      <section className="hp-stats">
        <article className="hp-stat"><span>Pending approvals</span><strong>{pending.length}</strong></article>
        <article className="hp-stat"><span>Authorized devices</span><strong>{devices.filter((d) => !d.revoked).length}</strong></article>
        <article className="hp-stat"><span>Online now</span><strong>{devices.filter((d) => !d.revoked && d.online).length}</strong></article>
        <article className="hp-stat"><span>Revoked devices</span><strong>{devices.filter((d) => d.revoked).length}</strong></article>
      </section>

      <section className="hp-panel">
        <div className="hp-section-heading">
          <div><p className="hp-eyebrow">REGISTRATION QUEUE</p><h2>Pending devices</h2></div>
          <span className="hp-count">{pending.length}</span>
        </div>
        {pending.length === 0 ? (
          <div className="hp-empty">No devices are waiting for approval.</div>
        ) : (
          <div className="hp-list">
            {pending.map((item) => (
              <article className="hp-device" key={item.installId}>
                <div className="hp-device-main">
                  <strong>{item.label || "Android device"}</strong>
                  <span>Requested {dateLabel(item.createdAt)}</span>
                  <code>{item.installId}</code>
                </div>
                <div className="hp-actions">
                  <button className="hp-button hp-primary" disabled={busy} onClick={() => void decide(item.installId, "approve")}>Approve</button>
                  <button className="hp-button hp-danger" disabled={busy} onClick={() => void decide(item.installId, "reject")}>Reject</button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="hp-panel">
        <div className="hp-section-heading">
          <div><p className="hp-eyebrow">DEVICE ACCESS</p><h2>Registered devices</h2></div>
          <span className="hp-count">{devices.length}</span>
        </div>
        {devices.length === 0 ? (
          <div className="hp-empty">No registered devices yet. Approve a phone after it requests registration.</div>
        ) : (
          <div className="hp-list">
            {devices.map((device) => (
              <article className="hp-device" key={device.deviceId}>
                <div className="hp-device-main">
                  <div className="hp-device-title">
                    <strong>{device.label || "Android device"}</strong>
                    <span className={device.revoked ? "hp-status hp-status-off" : device.online ? "hp-status hp-status-on" : "hp-status hp-status-off"}>
                      {device.revoked ? "Revoked" : device.online ? "Online" : "Offline"}
                    </span>
                  </div>
                  <span className="hp-device-id">{device.deviceId}</span>
                  <span>Last connected: {dateLabel(device.lastSeen)}</span>
                  <span>Access: {device.revoked ? "Revoked" : "Authorized"}</span>
                </div>
                {!device.revoked && (
                  <div className="hp-actions">
                    <button className="hp-button hp-danger" disabled={busy} onClick={() => void revoke(device.deviceId)}>Revoke access</button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="hp-panel">
        <div className="hp-section-heading">
          <div><p className="hp-eyebrow">PRIVATE CLOUD STORAGE</p><h2>Recordings</h2></div>
          <button className="hp-button hp-secondary" disabled={mediaBusy || !mediaDeviceId} onClick={() => void loadMedia(mediaDeviceId)}>Refresh recordings</button>
        </div>
        <p className="hp-muted">Recordings are stored privately in Cloudflare R2 and can only be opened from an authenticated administrator session.</p>
        <label htmlFor="media-device">Select phone</label>
        <select id="media-device" value={mediaDeviceId} onChange={(event) => void loadMedia(event.target.value)}>
          <option value="">Choose an authorized device</option>
          {devices.filter((device) => !device.revoked).map((device) => (
            <option key={device.deviceId} value={device.deviceId}>{device.label || "Android device"} · {device.deviceId}</option>
          ))}
        </select>
        {mediaItems.length > 0 && (
          <div className="hp-stats" aria-label="Cloud storage summary">
            <article className="hp-stat">
              <span>Uploaded files</span>
              <strong>{mediaItems.length}</strong>
            </article>
            <article className="hp-stat">
              <span>Total cloud storage</span>
              <strong>{formatBytes(mediaItems.reduce((total, item) => total + item.size, 0))}</strong>
            </article>
            <article className="hp-stat">
              <span>Video recordings</span>
              <strong>{mediaItems.filter((item) => item.contentType.startsWith("video/")).length}</strong>
            </article>
            <article className="hp-stat">
              <span>Audio recordings</span>
              <strong>{mediaItems.filter((item) => item.contentType.startsWith("audio/")).length}</strong>
            </article>
          </div>
        )}
        {mediaBusy && <p className="hp-muted" role="status">Loading recordings…</p>}
        {mediaError && <p className="hp-alert hp-error" role="alert">{mediaError}</p>}
        {mediaDeviceId && !mediaBusy && mediaItems.length === 0 && !mediaError && (
          <div className="hp-empty">No uploaded recordings were found for this device.</div>
        )}
        {mediaItems.length > 0 && (
          <div className="hp-list">
            {mediaItems.map((item) => (
              <article className="hp-device" key={item.key}>
                <div className="hp-device-main">
                  <strong>{item.fileName}</strong>
                  <span>{item.category.replaceAll("_", " ")} · {formatBytes(item.size)}</span>
                  <span>Uploaded: {dateLabel(Date.parse(item.uploadedAt))}</span>
                </div>
                <div className="hp-actions">
                  <button className="hp-button hp-primary" disabled={mediaBusy} onClick={() => void playMedia(item)}>
                    {playingMedia?.key === item.key ? "Reload player" : "Play"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
        {playingMedia && (
          <div className="hp-media-player">
            <h3>{playingMedia.fileName}</h3>
            {playingMedia.contentType.startsWith("video/") ? (
              <video controls playsInline preload="metadata" src={playingMedia.url} style={{ width: "100%", maxHeight: "65vh", background: "#000" }} />
            ) : (
              <audio controls preload="metadata" src={playingMedia.url} style={{ width: "100%" }} />
            )}
          </div>
        )}
      </section>

      <section className="hp-panel">
        <p className="hp-eyebrow">REMOTE CONTROL</p>
        <h2>Live screen and screenshot</h2>
        <p className="hp-muted">Choose an authorized phone and request a screen-sharing session. The phone user must approve Android’s screen-capture prompt before any screen content can be shared.</p>
        <label htmlFor="screen-device">Select phone</label>
        <select id="screen-device" value={screenDeviceId} onChange={(event) => setScreenDeviceId(event.target.value)}>
          <option value="">Choose an authorized device</option>
          {devices.filter((device) => !device.revoked).map((device) => (
            <option key={device.deviceId} value={device.deviceId}>{device.label || "Android device"} · {device.deviceId}</option>
          ))}
        </select>
        <div className="hp-actions">
          <button className="hp-button hp-primary" onClick={() => void requestScreenShare()} disabled={!screenDeviceId || screenStatus === "connecting" || screenStatus === "requesting"}>
            {screenStatus === "connecting" ? "Connecting…" : "Request screen sharing"}
          </button>
          <button className="hp-button hp-secondary" onClick={() => {
            const socket = screenSocket.current;
            if (!socket || socket.readyState !== WebSocket.OPEN || screenStatus !== "started") {
              setScreenMessage("Start screen sharing and approve the phone prompts first.");
              return;
            }
            socket.send(JSON.stringify({ type: "screen-capture-now", requestId: screenRequestId.current }));
            setScreenMessage("Screenshot request sent to the phone.");
          }} disabled={!screenSocket.current || screenStatus !== "started"}>
            Take screenshot
          </button>
          <button className="hp-button hp-secondary" onClick={() => { closeScreenSocket(true); setScreenStatus("stopped"); setScreenMessage("Stop request sent. The phone will stop sharing when it receives it."); }} disabled={!screenSocket.current}>
            Stop sharing
          </button>
        </div>
        <p className="hp-muted" role="status">{screenMessage || "No screen-sharing session is active."}</p>
        {screenImage && (
          <div className="hp-media-player">
            <h3>Latest phone screenshot</h3>
            <img src={screenImage} alt="Latest screenshot shared by the authorized phone" style={{ display: "block", width: "100%", maxHeight: "70vh", objectFit: "contain", background: "#000" }} />
          </div>
        )}
        <p className="hp-footnote">Screenshots are displayed only in this authenticated Controller session and are not saved to the phone’s Gallery or Vault.</p>
      </section>
      <footer className="hp-footer">HP Web Controller · Secure administrator session</footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
