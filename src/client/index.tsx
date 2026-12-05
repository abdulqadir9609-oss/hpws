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
  const [mediaCategory, setMediaCategory] = useState("all");
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [playingMedia, setPlayingMedia] = useState<{ key: string; url: string; contentType: string; fileName: string } | null>(null);
  const [screenDeviceId, setScreenDeviceId] = useState("");
  const [screenStatus, setScreenStatus] = useState("idle");
  const [screenMessage, setScreenMessage] = useState("");
  const [liveFrame, setLiveFrame] = useState("");
  const screenFrameChunks = useRef(new Map<string, { kind: string; count: number; parts: string[]; received: number }>());
  const screenSocket = useRef<WebSocket | null>(null);
  const mediaListCache = useRef(new Map<string, { expiresAt: number; media: MediaItem[] }>());
  const mediaListRequests = useRef(new Map<string, Promise<MediaItem[]>>());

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

  async function loadMedia(deviceId: string, forceRefresh = false) {
    if (!deviceId) return;
    setMediaBusy(true);
    setMediaError("");
    setPlayingMedia(null);
    setMediaDeviceId(deviceId);
    try {
      const cached = mediaListCache.current.get(deviceId);
      if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
        setMediaItems(cached.media);
        return;
      }

      let request = mediaListRequests.current.get(deviceId);
      if (!request || forceRefresh) {
        request = api<{ media: MediaItem[] }>(
          `media?deviceId=${encodeURIComponent(deviceId)}`, token,
        ).then((result) => {
          const media = result.media || [];
          mediaListCache.current.set(deviceId, {
            media,
            expiresAt: Date.now() + 60_000,
          });
          return media;
        }).finally(() => {
          if (mediaListRequests.current.get(deviceId) === request) {
            mediaListRequests.current.delete(deviceId);
          }
        });
        mediaListRequests.current.set(deviceId, request);
      }

      setMediaItems(await request);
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
    setLiveFrame("");
    screenFrameChunks.current.clear();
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
          requestId: crypto.randomUUID(),
        }));
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: string; status?: string; message?: string; id?: string; kind?: string; index?: number; count?: number; data?: string };
          if (message.type === "screen-frame-chunk") {
            const id = message.id || "";
            const index = message.index;
            const count = message.count;
            const data = message.data || "";
            if (!id || !Number.isInteger(index) || !Number.isInteger(count) || count! < 1 || count! > 256 || index! < 0 || index! >= count! || data.length > 8000) return;
            let frame = screenFrameChunks.current.get(id);
            if (!frame) {
              frame = { kind: message.kind || "FRAME", count: count!, parts: new Array(count!), received: 0 };
              screenFrameChunks.current.set(id, frame);
            }
            if (frame.count !== count || frame.parts[index!] !== undefined) return;
            frame.parts[index!] = data;
            frame.received += 1;
            if (frame.received === frame.count) {
              const encoded = frame.parts.join("");
              if (encoded.length <= 2_100_000) setLiveFrame("data:image/jpeg;base64," + encoded);
              screenFrameChunks.current.delete(id);
              while (screenFrameChunks.current.size > 3) {
                const oldest = screenFrameChunks.current.keys().next().value;
                if (oldest) screenFrameChunks.current.delete(oldest); else break;
              }
            }
          } else if (message.type === "screen-share-status") {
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
          <button className="hp-button hp-secondary" disabled={mediaBusy || !mediaDeviceId} onClick={() => void loadMedia(mediaDeviceId, true)}>Refresh recordings</button>
        </div>
        <p className="hp-muted">Recordings are stored privately in Cloudflare R2 and can only be opened from an authenticated administrator session.</p>
        <label htmlFor="media-device">Select phone</label>
        <select id="media-device" value={mediaDeviceId} onChange={(event) => void loadMedia(event.target.value)}>
          <option value="">Choose an authorized device</option>
          {devices.filter((device) => !device.revoked).map((device) => (
            <option key={device.deviceId} value={device.deviceId}>{device.label || "Android device"} · {device.deviceId}</option>
          ))}
        </select>
        {mediaBusy && <p className="hp-muted" role="status">Loading recordings…</p>}
        {mediaError && <p className="hp-alert hp-error" role="alert">{mediaError}</p>}
        {mediaDeviceId && !mediaBusy && mediaItems.length === 0 && !mediaError && (
          <div className="hp-empty">No uploaded recordings were found for this device.</div>
        )}
        {mediaDeviceId && (
          <div className="hp-media-categories" role="group" aria-label="Media category filter">
            {[
              ["all", "All Media"],
              ["audio_recordings", "Audio Recordings"],
              ["video_recordings", "Video Recordings"],
              ["hidden_photos", "Hidden Photos"],
              ["hidden_videos", "Hidden Videos"],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={mediaCategory === value ? "hp-button hp-primary" : "hp-button hp-secondary"}
                aria-pressed={mediaCategory === value}
                onClick={() => { setMediaCategory(value); setPlayingMedia(null); }}
              >{label}</button>
            ))}
          </div>
        )}
        {mediaItems.length > 0 && (() => {
          const visibleMedia = mediaCategory === "all"
            ? mediaItems
            : mediaItems.filter((item) => item.category === mediaCategory);
          return visibleMedia.length === 0 ? (
            <div className="hp-empty">No media found in this category.</div>
          ) : (
            <div className="hp-list">
              {visibleMedia.map((item) => (
                <article className="hp-device" key={item.key}>
                  <div className="hp-device-main">
                    <strong>{item.fileName}</strong>
                    <span>{item.category.replaceAll("_", " ")} · {formatBytes(item.size)}</span>
                    <span>Uploaded: {dateLabel(Date.parse(item.uploadedAt))}</span>
                  </div>
                  <div className="hp-actions">
                    <button className="hp-button hp-primary" disabled={mediaBusy} onClick={() => void playMedia(item)}>
                      {playingMedia?.key === item.key ? "Reload preview" : "Preview"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          );
        })()}
        {playingMedia && (
          <div className="hp-media-player">
            <div className="hp-section-heading">
              <h3>{playingMedia.fileName}</h3>
              <a className="hp-button hp-secondary" href={playingMedia.url} download={playingMedia.fileName}>Download</a>
            </div>
            {playingMedia.contentType.startsWith("video/") ? (
              <video controls playsInline preload="metadata" src={playingMedia.url} style={{ width: "100%", maxHeight: "65vh", background: "#000" }} />
            ) : playingMedia.contentType.startsWith("image/") ? (
              <img src={playingMedia.url} alt={playingMedia.fileName} style={{ display: "block", maxWidth: "100%", maxHeight: "65vh", objectFit: "contain", margin: "0 auto" }} />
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
          <button className="hp-button hp-secondary" onClick={() => { closeScreenSocket(true); screenFrameChunks.current.clear(); setLiveFrame(""); setScreenStatus("stopped"); setScreenMessage("Stop request sent. The phone will stop sharing when it receives it."); }} disabled={!screenSocket.current}>
            Stop sharing
          </button>
        </div>
        <p className="hp-muted" role="status">{screenMessage || "No screen-sharing session is active."}</p>
        <div className="hp-screen-viewer" aria-live="polite">
          {liveFrame ? <img src={liveFrame} alt="Live phone screen" /> : <div className="hp-empty">Waiting for the phone screen…</div>}
        </div>
        <p className="hp-footnote">The viewer displays screen frames sent by the authorised phone after Android screen-capture approval. Stop sharing to end the capture session.</p>
      </section>
      <footer className="hp-footer">HP Web Controller · Secure administrator session</footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
