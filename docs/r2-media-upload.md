# Private media upload API (R2)

This branch adds authenticated multipart uploads for private phone media. It does not deploy or change production.

## Cloudflare setup required before deployment

1. Create an R2 bucket named `hpws-media` in the same Cloudflare account as this Worker.
2. Keep the bucket private: do not enable public bucket access or expose an r2.dev URL.
3. Configure the `MEDIA_BUCKET` binding in `wrangler.json` for the target Worker environment.
4. Deploy only after the bucket and Worker environment have been verified.

No account credentials or tokens belong in source control.

## Authentication

Every request must include:
- `Authorization: Bearer <approved-device-token>`
- `X-HP-Device-ID: HPPHONE1` (or the assigned device ID)

The Worker validates the token against the existing device registry and rejects revoked devices. Object keys are scoped under the authenticated device ID.

## Supported media categories

The upload-init endpoint accepts exactly these category/content-type combinations:

| Category | Accepted content type |
|---|---|
| `audio_recordings` | `audio/*` |
| `video_recordings` | `video/*` |
| `hidden_photos` | `image/*` |
| `hidden_videos` | `video/*` |

The server rejects category/MIME mismatches. The current implementation accepts audio, video, and image MIME types matching `audio/*`, `video/*`, or `image/*` respectively.

## Multipart API

All endpoints are POST and use `https://hpws.webae.workers.dev`.

### Start

`POST /api/media/uploads/init`

JSON:

```json
{
  "category": "video_recordings",
  "fileName": "segment-0001.mp4",
  "contentType": "video/mp4",
  "size": 123456789
}
```

The `category` must be one of the four values above. `size` must be a positive safe integer no larger than 5 GiB. The response includes `key`, `uploadId`, and a recommended 16 MiB part size.

### Upload each part

`POST /api/media/uploads/part?key=<key>&uploadId=<uploadId>&partNumber=<1-based-number>`

Send the raw part bytes as the request body. The response returns the part number and R2 ETag. Part numbers begin at 1; non-final parts must meet R2's multipart minimum size. The Worker rejects an individual request body larger than 64 MiB.

### Complete

`POST /api/media/uploads/complete`

JSON:

```json
{
  "key": "<key-from-init>",
  "uploadId": "<upload-id-from-init>",
  "parts": [
    { "partNumber": 1, "etag": "<etag-from-part-1>" }
  ]
}
```

A successful response returns `ok: true`, `verified: true`, the object key, ETag, and stored size. The phone must retain its local source file unless it receives this successful completion response and verifies that the returned size matches the source file.

### Abort

`POST /api/media/uploads/abort`

JSON with the upload `key` and `uploadId`. This abandons an incomplete multipart upload.

## Android and Web Controller integration status

This is the Worker-side upload API foundation. The Android app must still be wired to call these endpoints when a media file is finalized, upload parts, complete the multipart session, and verify the returned size before marking the local file as safely uploaded. The Android uploader must retain local files on network errors, incomplete uploads, or verification failures and retry pending uploads when connectivity returns.

The Web Controller media browser/download experience is a separate integration task. A successful Worker dry-run or automated test does not prove that a physical Android device has uploaded to the live R2 bucket.

Do not delete local Vault media based only on part-upload success. Only a successful, size-verified completion response is an upload confirmation.

## Multipart upload-session tracking and cleanup

The Worker records each newly initialized multipart upload in the registry Durable Object. The record is scoped to the authenticated device and contains the R2 object key, upload ID, creation time, last activity time, in-flight operation count, and cleanup state.

- Each part upload, completion, and explicit abort must acquire an in-flight session operation before calling R2.
- Part uploads may run concurrently, but completion and explicit abort require an exclusive claim and are rejected while any part is in flight.
- Each operation has a 60-minute lease. If a Worker request terminates before its cleanup handler runs, the Durable Object recovers the expired claim instead of leaving the session permanently stuck.
- Only tracked sessions with no valid operation lease and at least six days of inactivity are eligible for automatic abort. This leaves a 24-hour margin before R2's documented seven-day incomplete multipart upload expiry.
- Cleanup marks a session as aborting before calling R2, so a concurrent part request cannot start after cleanup claims it.
- If R2 abort fails, the session remains tracked and cleanup retries later. The Durable Object alarm shares its schedule with existing ticket, login-limit, and revocation maintenance.
- The implementation does not attempt to list active multipart uploads through the R2Bucket API.

The phone must retain its local source media until the upload completion response confirms the expected object size.
