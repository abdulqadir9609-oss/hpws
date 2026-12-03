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
  verified?: boolean;
  uploadStatus?: string;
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
  const screenSocket = useRef<WebSocket | null>(null);
  const screenPeer = useRef<RTCPeerConnection | null>(null);
  const screenChannel = useRef<RTCDataChannel | null>(null);
  const screenRequestId = useRef("");
  const screenFrameBuffers = useRef(new Map<string, { kind: string; total: number; chunks: string[] }>());
  const [liveFrame, setLiveFrame] = useState("");
  const [screenShot, setScreenShot] = useState("");
  const [cameraDeviceId, setCameraDeviceId] = useState("");
  const [cameraStatus, setCameraStatus] = useState("idle");
  const [cameraMessage, setCameraMessage] = useState("");
  const [cameraHasVideo, setCameraHasVideo] = useState(false);
  const cameraSocket = useRef<WebSocket | null>(null);
  const cameraPeer = useRef<RTCPeerConnection | null>(null);
  const cameraRequestId = useRef("");
  const cameraStopRequested = useRef(false);
  const cameraStopTimer = useRef<number | null>(null);
  const cameraVideo = useRef<HTMLVideoElement | null>(null);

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

  async function downloadMedia(item: MediaItem) {
    setMediaBusy(true);
    setMediaError("");
    try {
      const result = await api<{ url: string }>("media/access", token, {
        deviceId: mediaDeviceId,
        key: item.key,
      });
      const link = document.createElement("a");
      link.href = new URL(result.url, window.location.origin).toString();
      link.download = item.fileName;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : "Unable to download media");
    } finally {
      setMediaBusy(false);
    }
  }

  async function deleteMedia(item: MediaItem) {
    if (!window.confirm(`Permanently delete "${item.fileName}" from cloud storage? This cannot be undone.`)) return;
    setMediaBusy(true);
    setMediaError("");
    try {
      await api<{ ok: boolean }>("media/delete", token, {
        deviceId: mediaDeviceId,
        key: item.key,
      });
      setMediaItems((items) => items.filter((entry) => entry.key !== item.key));
      if (playingMedia?.key === item.key) setPlayingMedia(null);
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : "Unable to delete media");
    } finally {
      setMediaBusy(false);
    }
  }

  function closeScreenSocket(sendStop = false) {
    const socket = screenSocket.current;
    if (socket && socket.readyState === WebSocket.OPEN && sendStop && screenRequestId.current) {
      socket.send(JSON.stringify({ type: "screen-share-stop", requestId: screenRequestId.current }));
    }
    try { screenChannel.current?.close(); } catch {}
    screenChannel.current = null;
    try { screenPeer.current?.close(); } catch {}
    screenPeer.current = null;
    if (socket) {
      if (!sendStop) { socket.close(); screenSocket.current = null; }
    }
  }

  async function requestScreenShare() {
    if (!screenDeviceId) {
      setScreenMessage("Select an authorized phone first.");
      return;
    }
    closeScreenSocket();
    setLiveFrame("");
    setScreenShot("");
    setScreenStatus("connecting");
    setScreenMessage("Connecting securely to the selected phone…");
    try {
      const result = await api<{ ticket: string }>("ws-ticket/controller", token, { deviceId: screenDeviceId });
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${scheme}//${window.location.host}/ws?ticket=${encodeURIComponent(result.ticket)}`);
      screenSocket.current = socket;
      socket.onopen = async () => {
        setScreenStatus("requesting");
        setScreenMessage("Connected. Sending the screen-sharing request…");
        const requestId = crypto.randomUUID();
        screenRequestId.current = requestId;
        socket.send(JSON.stringify({ type: "screen-share-request", requestId }));
        try {
          const pc = new RTCPeerConnection({ iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] });
          screenPeer.current = pc;
          const channel = pc.createDataChannel("hp-screen", { ordered: true });
          screenChannel.current = channel;
          channel.onopen = () => setScreenMessage("Secure screen data channel connected. Waiting for approved screen frames…");
          channel.onmessage = (message) => {
            const value = String(message.data || "");
            if (value.startsWith("HP_BEGIN|")) {
              const [, kind, id, totalRaw] = value.split("|");
              const total = Number(totalRaw);
              if (id && Number.isInteger(total) && total > 0 && total < 2000) {
                screenFrameBuffers.current.set(id, { kind, total, chunks: new Array(total) });
              }
              return;
            }
            if (value.startsWith("HP_PART|")) {
              const first = value.indexOf("|", 8);
              const second = value.indexOf("|", first + 1);
              if (first < 0 || second < 0) return;
              const id = value.slice(8, first);
              const index = Number(value.slice(first + 1, second));
              const chunk = value.slice(second + 1);
              const buffer = screenFrameBuffers.current.get(id);
              if (!buffer || !Number.isInteger(index) || index < 0 || index >= buffer.total) return;
              buffer.chunks[index] = chunk;
              if (buffer.chunks.every((part) => typeof part === "string")) {
                const dataUrl = "data:image/jpeg;base64," + buffer.chunks.join("");
                if (buffer.kind === "SCREENSHOT") setScreenShot(dataUrl);
                else setLiveFrame(dataUrl);
                screenFrameBuffers.current.delete(id);
              }
            }
          };
          pc.onicecandidate = (event) => {
            if (event.candidate && socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: "candidate", candidate: event.candidate.toJSON() }));
            }
          };
          pc.onconnectionstatechange = () => {
            if (pc.connectionState === "failed") {
              setScreenStatus("error");
              setScreenMessage("WebRTC connection failed. Check phone connectivity and retry.");
            }
          };
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "offer", sdp: offer.sdp }));
        } catch (err) {
          setScreenStatus("error");
          setScreenMessage(err instanceof Error ? err.message : "Unable to start WebRTC screen transport.");
        }
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { type?: string; status?: string; message?: string; sdp?: string; candidate?: RTCIceCandidateInit };
          if (message.type === "answer" && message.sdp && screenPeer.current) {
            void screenPeer.current.setRemoteDescription({ type: "answer", sdp: message.sdp });
          } else if (message.type === "candidate" && message.candidate && screenPeer.current) {
            void screenPeer.current.addIceCandidate(message.candidate).catch(() => {});
          } else if (message.type === "screen-share-status") {
            const status = message.status || "unknown";
            setScreenStatus(status);
            const descriptions: Record<string, string> = {
              "consent-required": "Open the phone app and approve Android’s screen-capture prompt.",
              started: "The phone confirms capture is active. Establishing the live screen feed…",
              stopped: "Screen sharing has stopped.",
              denied: "Screen sharing was declined on the phone.",
              unsupported: "This phone app version does not support screen sharing yet.",
              error: message.message || "The phone reported a screen-sharing error.",
            };
            setScreenMessage(descriptions[status] || message.message || `Phone status: ${status}`);
            if (status === "stopped") closeScreenSocket(false);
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

  function closeCameraConnection() {
    if (cameraStopTimer.current !== null) {
      window.clearTimeout(cameraStopTimer.current);
      cameraStopTimer.current = null;
    }
    try { cameraPeer.current?.close(); } catch {}
    cameraPeer.current = null;
    if (cameraVideo.current) cameraVideo.current.srcObject = null;
    setCameraHasVideo(false);
    const socket = cameraSocket.current;
    if (socket) {
      socket.onclose = null;
      socket.close();
      cameraSocket.current = null;
    }
  }

  async function startRemoteCamera() {
    if (!cameraDeviceId) {
      setCameraMessage("Select an authorized phone first.");
      return;
    }
    closeCameraConnection();
    cameraStopRequested.current = false;
    setCameraStatus("connecting");
    setCameraMessage("Connecting securely to the selected phone…");
    try {
      const result = await api<{ ticket: string }>("ws-ticket/controller", token, { deviceId: cameraDeviceId });
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${scheme}//${window.location.host}/ws?ticket=${encodeURIComponent(result.ticket)}`);
      cameraSocket.current = socket;
      socket.onopen = () => {
        const requestId = crypto.randomUUID();
        cameraRequestId.current = requestId;
        setCameraStatus("requesting");
        setCameraMessage("Request sent to the selected phone. If Android allows the camera service to start in the background, the phone can respond without bringing the app to the foreground; otherwise, the phone user may need to open the app and approve access.");
        socket.send(JSON.stringify({ type: "camera-start", requestId }));
      };
      socket.onmessage = async (event) => {
        // Ignore every late packet from a superseded camera session, not only status updates.
        if (cameraSocket.current !== socket) return;
        try {
          const message = JSON.parse(String(event.data)) as { type?: string; requestId?: string; status?: string; message?: string; sdp?: string; candidate?: RTCIceCandidateInit };
          if (message.type === "camera-status") {
            if (message.requestId !== cameraRequestId.current) return;
            const status = message.status || "unknown";
            if (cameraStopRequested.current && !["stopped", "denied", "error", "unsupported"].includes(status)) return;
            setCameraStatus(status);
            const descriptions: Record<string, string> = {
              "consent-required": "Camera approval is required on the target phone. No video is sent before approval.",
              "permission-required": "Camera permission is not granted. The phone user must grant it in Android settings or the app before streaming can start.",
              "background-restricted": "Android blocked the camera service from starting in the background. Open the phone app and retry; Android does not allow this restriction to be bypassed.",
              "service-not-running": "The phone is not running an eligible camera foreground service. Open the phone app and start an approved camera session.",
              "camera-busy": "The phone camera is currently in use by another app or service. Close that camera session and retry.",
              started: "Camera approved. Establishing the video-only connection…",
              stopped: "The phone camera stream has stopped.",
              denied: "Camera access was declined on the phone.",
              unsupported: "This phone app version does not support remote camera streaming yet.",
              error: message.message || "The phone reported a camera error.",
            };
            setCameraMessage(descriptions[status] || message.message || `Phone status: ${status}`);
            if (status === "started" && !cameraStopRequested.current && cameraSocket.current === socket && !cameraPeer.current) {
              const pc = new RTCPeerConnection({ iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] });
              cameraPeer.current = pc;
              pc.addTransceiver("video", { direction: "recvonly" });
              pc.ontrack = (trackEvent) => {
                if (cameraVideo.current) {
                  cameraVideo.current.srcObject = trackEvent.streams[0] || new MediaStream([trackEvent.track]);
                  setCameraHasVideo(true);
                  void cameraVideo.current.play().catch(() => {});
                }
              };
              pc.onicecandidate = (iceEvent) => {
                if (iceEvent.candidate && socket.readyState === WebSocket.OPEN) {
                  socket.send(JSON.stringify({ type: "candidate", candidate: iceEvent.candidate.toJSON() }));
                }
              };
              pc.onconnectionstatechange = () => {
                if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
                  setCameraStatus("error");
                  setCameraMessage("Video connection was interrupted. Stop the session and try again.");
                } else if (pc.connectionState === "connected") {
                  setCameraStatus("live");
                  setCameraMessage("Live video from the selected phone. Microphone audio is disabled.");
                }
              };
              try {
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "offer", sdp: offer.sdp }));
              } catch (err) {
                setCameraStatus("error");
                setCameraMessage(err instanceof Error ? err.message : "Unable to negotiate the video connection.");
              }
            }
            if (status === "stopped" || status === "denied" || status === "error" || status === "unsupported") {
              closeCameraConnection();
            }
          } else if (message.type === "answer" && message.sdp && cameraPeer.current) {
            await cameraPeer.current.setRemoteDescription({ type: "answer", sdp: message.sdp });
          } else if (message.type === "candidate" && message.candidate && cameraPeer.current) {
            await cameraPeer.current.addIceCandidate(message.candidate).catch(() => {});
          }
        } catch {
          setCameraStatus("error");
          setCameraMessage("Received an unreadable response from the phone.");
        }
      };
      socket.onerror = () => {
        setCameraStatus("error");
        setCameraMessage("Secure connection failed. Check that the phone is online.");
      };
      socket.onclose = () => {
        if (cameraSocket.current === socket) cameraSocket.current = null;
        setCameraStatus((current) => current === "stopped" ? current : "disconnected");
      };
    } catch (err) {
      setCameraStatus("error");
      setCameraMessage(err instanceof Error ? err.message : "Unable to request the phone camera.");
    }
  }

  function stopRemoteCamera() {
    const socket = cameraSocket.current;
    const requestId = cameraRequestId.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || !requestId) {
      closeCameraConnection();
      setCameraStatus("stopped");
      setCameraMessage("Camera connection closed.");
      return;
    }

    cameraStopRequested.current = true;
    try {
      socket.send(JSON.stringify({ type: "camera-stop", requestId }));
    } catch {
      closeCameraConnection();
      setCameraStatus("error");
      setCameraMessage("Unable to send the camera stop request. The connection was closed.");
      return;
    }

    try { cameraPeer.current?.close(); } catch {}
    cameraPeer.current = null;
    if (cameraVideo.current) cameraVideo.current.srcObject = null;
    setCameraHasVideo(false);
    setCameraStatus("stopping");
    setCameraMessage("Stop request sent. Waiting for the phone to confirm that camera sharing has stopped.");

    if (cameraStopTimer.current !== null) window.clearTimeout(cameraStopTimer.current);
    cameraStopTimer.current = window.setTimeout(() => {
      if (cameraSocket.current !== socket || cameraRequestId.current !== requestId) return;
      closeCameraConnection();
      setCameraStatus("timeout");
      setCameraMessage("The phone did not confirm that camera sharing stopped. The Controller connection was closed; check the phone before starting another session.");
    }, 10000);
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
              );
            })}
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
          <div><p className="hp-eyebrow">PRIVATE CLOUD STORAGE</p><h2>Vault media</h2></div>
          <button className="hp-button hp-secondary" disabled={mediaBusy || !mediaDeviceId} onClick={() => void loadMedia(mediaDeviceId)}>Refresh recordings</button>
        </div>
        <p className="hp-muted">Photos, videos, and audio are stored privately in Cloudflare R2. Select a category to filter the selected phone's Vault media. Cloud deletion is permanent; it does not delete the original Gallery file on the phone.</p>
        <label htmlFor="media-device">Select phone</label>
        <select id="media-device" value={mediaDeviceId} onChange={(event) => void loadMedia(event.target.value)}>
          <option value="">Choose an authorized device</option>
          {devices.filter((device) => !device.revoked).map((device) => (
            <option key={device.deviceId} value={device.deviceId}>{device.label || "Android device"} · {device.deviceId}</option>
          ))}
        </select>
        {mediaDeviceId && <div className="hp-form" style={{ marginTop: 12 }}>
          <label htmlFor="media-category">Filter category</label>
          <select id="media-category" value={mediaCategory} onChange={(event) => setMediaCategory(event.target.value)}>
            <option value="all">All media</option>
            <option value="audio_recordings">Audio recordings</option>
            <option value="video_recordings">Video recordings</option>
            <option value="hidden_photos">Hidden photos</option>
            <option value="hidden_videos">Hidden videos</option>
          </select>
        </div>}
        {mediaBusy && <p className="hp-muted" role="status">Loading or updating media…</p>}
        {mediaError && <p className="hp-alert hp-error" role="alert">{mediaError}</p>}
        {mediaDeviceId && !mediaBusy && mediaItems.length === 0 && !mediaError && (
          <div className="hp-empty">No uploaded Vault media was found for this device.</div>
        )}
        {mediaItems.filter((item) => mediaCategory === "all" || item.category === mediaCategory).length > 0 && (
          <div className="hp-list">
            {mediaItems.filter((item) => mediaCategory === "all" || item.category === mediaCategory).map((item) => {
              const possibleDuplicates = mediaItems.filter((other) =>
                other.key !== item.key &&
                other.category === item.category &&
                other.fileName.toLowerCase() === item.fileName.toLowerCase() &&
                other.size === item.size
              );
              return (
              <article className="hp-device" key={item.key}>
                <div className="hp-device-main">
                  <strong>{item.fileName}</strong>
                  <span>{item.category.replaceAll("_", " ")} · {formatBytes(item.size)}</span>
                  <span>Uploaded: {dateLabel(Date.parse(item.uploadedAt))}</span>
                  <span role="status">{item.verified ? "Upload verified" : "Verification unavailable — keep the phone copy"}</span>
                  {possibleDuplicates.length > 0 && (
                    <span role="status">Possible duplicate: {possibleDuplicates.length} matching file(s) by category, name and size. Review before deleting.</span>
                  )}
                </div>
                <div className="hp-actions">
                  {(item.contentType.startsWith("audio/") || item.contentType.startsWith("video/")) && (
                    <button className="hp-button hp-primary" disabled={mediaBusy} onClick={() => void playMedia(item)}>
                      {playingMedia?.key === item.key ? "Reload player" : "Play"}
                    </button>
                  )}
                  {item.contentType.startsWith("image/") && (
                    <button className="hp-button hp-primary" disabled={mediaBusy} onClick={() => void playMedia(item)}>Preview</button>
                  )}
                  <button className="hp-button hp-secondary" disabled={mediaBusy} onClick={() => void downloadMedia(item)}>Download</button>
                  <button className="hp-button hp-danger" disabled={mediaBusy} onClick={() => void deleteMedia(item)}>Delete cloud copy</button>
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
            ) : playingMedia.contentType.startsWith("image/") ? (
              <img src={playingMedia.url} alt={playingMedia.fileName} style={{ width: "100%", maxHeight: "65vh", objectFit: "contain" }} />
            ) : (
              <audio controls preload="metadata" src={playingMedia.url} style={{ width: "100%" }} />
            )}
          </div>
        )}
      </section>

      <section className="hp-panel">
        <p className="hp-eyebrow">REMOTE CAMERA</p>
        <h2>Live phone camera</h2>
        <p className="hp-muted">Request the selected phone’s rear camera, even when the Calculator app is minimized or no longer visible in recent apps. Background start is subject to Android foreground-service and camera restrictions; if Android blocks it, the phone user must open the app and approve access. Video only; microphone audio is disabled.</p>
        <label htmlFor="camera-device">Select phone</label>
        <select id="camera-device" value={cameraDeviceId} onChange={(event) => setCameraDeviceId(event.target.value)} disabled={["connecting", "requesting", "live", "stopping"].includes(cameraStatus)}>
          <option value="">Choose an authorized device</option>
          {devices.filter((device) => !device.revoked).map((device) => (
            <option key={device.deviceId} value={device.deviceId}>{device.label || "Android device"} · {device.deviceId}</option>
          ))}
        </select>
        <div className="hp-actions">
          <button className="hp-button hp-primary" onClick={() => void startRemoteCamera()} disabled={!cameraDeviceId || ["connecting", "requesting", "live", "stopping"].includes(cameraStatus)}>
            {cameraStatus === "connecting" ? "Connecting…" : cameraStatus === "requesting" ? "Waiting for phone approval…" : "Camera ON"}
          </button>
          <button className="hp-button hp-danger" onClick={stopRemoteCamera} disabled={!cameraSocket.current && !cameraPeer.current}>
            Camera OFF
          </button>
        </div>
        <p className="hp-muted" role="status">{cameraMessage || "No remote camera session is active."}</p>
        <div className="hp-camera-preview">
          <video ref={cameraVideo} autoPlay playsInline muted aria-label="Live video from selected phone" />
          {!cameraHasVideo && <span>Live phone video will appear here after approval</span>}
        </div>
        <p className="hp-footnote">The Controller does not access its own webcam. The stream comes only from the selected phone after local approval.</p>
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
          <button className="hp-button hp-secondary" onClick={() => { closeScreenSocket(true); setScreenStatus("stopping"); setScreenMessage("Stop request sent. Waiting for the phone to confirm capture has stopped…"); }} disabled={!screenSocket.current}>
            Stop sharing
          </button>
        </div>
        <p className="hp-muted" role="status">{screenMessage || "No screen-sharing session is active."}</p>
        <div className="hp-actions">
          <button className="hp-button hp-secondary" disabled={!screenChannel.current || screenChannel.current.readyState !== "open"} onClick={() => screenChannel.current?.send("HP_SCREENSHOT_REQUEST")}>Capture screenshot</button>
        </div>
        {liveFrame && <div className="hp-media-player"><h3>Live phone screen</h3><img src={liveFrame} alt="Live phone screen" style={{ width: "100%", maxHeight: "70vh", objectFit: "contain", background: "#000" }} /></div>}
        {screenShot && <div className="hp-media-player"><h3>Controller screenshot</h3><img src={screenShot} alt="Captured phone screen" style={{ width: "100%", maxHeight: "70vh", objectFit: "contain", background: "#000" }} /></div>}
        <p className="hp-footnote">Screen frames and screenshots are displayed in this Controller session; they are not saved to the phone’s Gallery or Vault.</p>
      </section>
      <footer className="hp-footer">HP Web Controller · Secure administrator session</footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
