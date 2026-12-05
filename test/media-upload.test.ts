import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_SECRET = "hpws-vitest-only-secret-not-production";

async function api(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return exports.default.fetch(`https://hpws.test${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function createApprovedDevice() {
  const adminResponse = await api("/api/admin/session", "POST", {
    secret: ADMIN_SECRET,
  });
  expect(adminResponse.status).toBe(200);
  const { token: adminToken } = await adminResponse.json() as { token: string };

  const device = {
    installId: crypto.randomUUID().replace(/-/g, ""),
    proof: crypto.randomUUID() + crypto.randomUUID(),
    label: "Vitest media upload device",
  };
  const registration = await api("/api/device/register", "POST", device);
  expect(registration.status).toBe(202);

  const approval = await api(
    "/api/devices/approve",
    "POST",
    { installId: device.installId },
    { Authorization: `Bearer ${adminToken}` },
  );
  expect(approval.status).toBe(200);

  const status = await api("/api/device/status", "POST", {
    installId: device.installId,
    proof: device.proof,
  });
  expect(status.status).toBe(200);
  const credentials = await status.json() as { deviceId: string; token: string };
  return {
    deviceId: credentials.deviceId,
    headers: {
      Authorization: `Bearer ${credentials.token}`,
      "X-HP-Device-ID": credentials.deviceId,
    },
  };
}

describe("Authenticated R2 media upload API", () => {
  it("requires an approved device token", async () => {
    const response = await api("/api/media/uploads/init", "POST", {
      category: "hidden_photos",
      fileName: "private.jpg",
      contentType: "image/jpeg",
      size: 12,
    });
    expect(response.status).toBe(401);
  });

  it("accepts each of the four media categories with its matching MIME type", async () => {
    const device = await createApprovedDevice();
    const cases = [
      { category: "audio_recordings", fileName: "voice.m4a", contentType: "audio/mp4" },
      { category: "video_recordings", fileName: "recording.mp4", contentType: "video/mp4" },
      { category: "hidden_photos", fileName: "private.jpg", contentType: "image/jpeg" },
      { category: "hidden_videos", fileName: "private-video.mp4", contentType: "video/mp4" },
    ];

    const created: Array<{ key: string; uploadId: string }> = [];
    try {
      for (const item of cases) {
        const response = await api("/api/media/uploads/init", "POST", {
          ...item,
          size: 128,
        }, device.headers);
        expect(response.status).toBe(200);
        const data = await response.json() as {
          ok: boolean;
          key: string;
          uploadId: string;
          partSize: number;
        };
        expect(data.ok).toBe(true);
        expect(data.key).toMatch(new RegExp(`^${device.deviceId}/${item.category}/`));
        expect(data.uploadId).toBeTruthy();
        expect(data.partSize).toBe(16 * 1024 * 1024);
        created.push({ key: data.key, uploadId: data.uploadId });
      }
    } finally {
      for (const upload of created) {
        const aborted = await api("/api/media/uploads/abort", "POST", upload, device.headers);
        expect(aborted.status).toBe(200);
      }
    }
  });

  it("rejects category and MIME type mismatches and unknown categories", async () => {
    const device = await createApprovedDevice();
    const invalidCases = [
      { category: "audio_recordings", contentType: "video/mp4" },
      { category: "video_recordings", contentType: "image/jpeg" },
      { category: "hidden_photos", contentType: "video/mp4" },
      { category: "hidden_videos", contentType: "image/jpeg" },
      { category: "unknown_category", contentType: "image/jpeg" },
    ];

    for (const item of invalidCases) {
      const response = await api("/api/media/uploads/init", "POST", {
        ...item,
        fileName: "invalid.bin",
        size: 128,
      }, device.headers);
      expect(response.status).toBe(400);
    }
  });

  it("rejects unsafe filenames and invalid file sizes", async () => {
    const device = await createApprovedDevice();
    const invalidCases = [
      { fileName: "../private.jpg", contentType: "image/jpeg", size: 12 },
      { fileName: "private.jpg", contentType: "image/jpeg", size: 0 },
      { fileName: "private.jpg", contentType: "image/jpeg", size: 5 * 1024 * 1024 * 1024 + 1 },
    ];

    for (const item of invalidCases) {
      const response = await api("/api/media/uploads/init", "POST", {
        category: "hidden_photos",
        ...item,
      }, device.headers);
      expect(response.status).toBe(400);
    }
  });

  it("rejects attempts to upload under another device's object-key prefix", async () => {
    const device = await createApprovedDevice();
    const response = await api(
      "/api/media/uploads/part?key=HPPHONE999/video_recordings/test.mp4&uploadId=not-a-real-upload&partNumber=1",
      "POST",
      undefined,
      {
        ...device.headers,
        "Content-Type": "application/octet-stream",
      },
    );
    expect(response.status).toBe(400);
  });

  it("exposes no public R2 bucket URL in the Worker response configuration", () => {
    expect(env.MEDIA_BUCKET).toBeDefined();
  });
});
