# Object storage

Job photos and customer videos, receipt and price photos, signatures, invoice PDFs and call recordings use the S3-compatible
adapter in `packages/money`; [deploy.md](deploy.md) owns the worker's recording-copy flow. The API grants uploads only to the job's
current lead, within their business; the desk and the assignee receive short-lived read links through
the existing job record and receipt cards. A handyman only offered the job sees its photos and customer videos, never a
receipt, price photo or signature.

Receipt and `price_photo` uploads may precede booking; other job-file uploads require a confirmed
booking. Both proof kinds accept images up to 15,000,000 bytes and cannot be task-scoped.

The production API and worker read the object-storage settings documented in
[deploy.md](deploy.md). Outside the
production entry points, `objectStoreFromEnv` and `documentStoreFromEnv` read the same settings
under these names, the first four required together:

| Variable                       | Value                                                                      |
| ------------------------------ | -------------------------------------------------------------------------- |
| `FILE_STORE_ENDPOINT`          | HTTPS origin of the S3 service, with no bucket, path, query or credentials |
| `FILE_STORE_BUCKET`            | Private bucket name                                                        |
| `FILE_STORE_ACCESS_KEY_ID`     | Bucket access key                                                          |
| `FILE_STORE_SECRET_ACCESS_KEY` | Bucket secret                                                              |
| `FILE_STORE_REGION`            | Bucket region for Hetzner; `auto` for Cloudflare R2 (the default)          |

Inbound customer WhatsApp photos and videos are copied by the worker before the desk reads or
routes the turn, inline rather than through a separate media queue job. The signed webhook records
the provider ids; the worker downloads from the
configured account's [Twilio Media API](https://www.twilio.com/docs/messaging/api/media-resource),
never a URL from the message. Credentials are sent only to the Twilio API, and supported HTTPS
CDN redirects are fetched without them. Downloads time out after 30 seconds and stop at 100 MiB,
WhatsApp's own cap on a file sent to a business, for photos and videos alike; the connection is
closed at once when the provider declares a larger file. Email attachments have the same limit.
JPEG, PNG, GIF and WebP photos and MP4, QuickTime and WebM videos must match their content
type and file signature. SVG and other unsupported formats are not copied.
A PDF is not copied when it arrives: the turn keeps the provider's pointer. When a landlord files it as a
safety paper in the chat, it is downloaded then, checked for its type and signature the same way, and stored.
The media model reads a landlord's paper (PDF or photo) for its kind and dates, under the data terms below.
The worker writes a business-scoped object, verifies its type and SHA-256 by reading it back, then
records `document.stored`. The turn's existing document ids and `document.job_attributed` events
bind the files to the enquiry or accepted job. The desk and authorized handyman receive fresh read
links from the existing job-sheet response, including customer videos on open offers. The Work
response also grants a thumbnail link to the first readable customer photo, by creation time, for
each offered or assigned job; unreadable photos are skipped. Work card display is documented in
[the web app README](../apps/web/README.md).

Photos and videos arrive from WhatsApp and from email. An email's image and video attachments are
copied by the same worker step, through Resend's inbound attachment API
(`GET /emails/receiving/{email_id}/attachments/{id}`, which answers with a short-lived
`download_url` that is fetched over https without credentials), under the same type, signature and
size limits. Inline images smaller than 16 KiB (signature logos) are ignored. Each email keeps up to eight
photos and videos within the size limits; oversized files do not count towards that limit. Other
attachment types are named on the turn like unsupported WhatsApp attachments; oversized and excess
photos or videos are counted without keeping a file pointer. Any of these skipped attachments puts
an “attachment received by email that was not imported, open in the inbox” item on Ben’s desk. The readable email text continues through its
existing handling, and the notice does not change customer contact after handover.

The production worker supplies a stored-media description route through the model layer. See the
[agents guide](../packages/agents/README.md#model-routes-and-settings) for routing, required model
keys and media model selection. No model key is required on the web app. Explicit
`desk.scoping.describe` dependencies still take precedence in tests and alternate hosts.

The route reads the verified object, checks its media type, and asks the configured Gemini model
for a factual JSON description and confidence. Provider calls time out after 30 seconds;
inline media is limited to 14 MiB so base64 and the prompt fit the request limit. A larger
customer video is read from a copy ffmpeg makes (its first three minutes at 480 pixels wide, sound
kept), and a larger photo from a JPEG copy at most 2,048 pixels on its longer side; the stored
original is unchanged. Media that cannot be shrunk goes to human review. The [Gemini content API](https://ai.google.dev/api/generate-content)
and [video guide](https://ai.google.dev/gemini-api/docs/video-understanding) describe the wire format.
Through the gateway, every request carries the no-collection, zero-retention policy. The direct route
to Google cannot say either on a request, so it sends nothing until the deploy sets
`HANDY_MEDIA_DIRECT_CONFIRMED=1`; a process on the gateway route never falls through to it
([deploy guide](deploy.md)).
A successful description is persisted on the turn and as a sourced case-file fact, so Scoping
can continue. A later inbound turn retries previously undescribed media; successful recovery
releases that turn's review hold and resolves its review/overdue exception. Already described
objects are not sent to a model again. Receiving media suppresses further photo requests even
when its description failed.

Missing keys, provider errors, or invalid descriptions log `about: "customer media description"`
with only the media id and a safe reason code, never provider bodies, URLs, keys, or customer text.
The worker remains available without the selected route’s key, but each attempted description
reports the missing key and uses the review fallback.
For a stored attachment awaiting review, the desk sends one short acknowledgement with a text-or-call
alternative. Ben receives an urgent media-review exception with a deadline 30 minutes after the
hold began. Saving the hold atomically queues `media.review_due`; an unanswered deadline closes
that card and raises a higher-priority founder card, preserving the review hold and its original
media until a person answers or description succeeds. Closed or released reviews do not escalate;
retries do not reset the deadline or duplicate the escalation. The deadline is shown on the desk.
No dimensions or diagnosis are inferred when description fails. Download or validation failures
remain unreadable provider pointers: the customer is asked to resend, type the details or choose a
call. A customer's voice note is transcribed by Deepgram at intake (ruling 206), before the
opt-out classifier, the router and the desk read the burst: the worker reads the audio from the
provider with the same media credentials, sends it to the model layer's transcribe route, and drops
it. No audio is stored, so none outlives the provider's own copy; the words become the turn's text,
marked as a voice note, and are kept and aged out like any typed message (`conversation`
retention). The Deepgram minutes are metered once per turn as a `voice_note` run. If a case file
already holds the turn when transcription succeeds, the same transaction updates its saved words,
unopened attachments and voice-note count, and records the metering run if absent.
A note that cannot be downloaded or transcribed logs `about: "voice note transcription"`
with the turn id, the stage and a
safe reason. Its media entry is marked failed with a `turn.voice_note_failed` event in the same
transaction; later intake passes and queue retries do not attempt it again. It stays named as
unopened on the turn and gets the honest ask to type it;
no transcript is invented. Failed voice notes do not open Ben's media-review card. On the lead
path, the ask to type it is an extra bubble in the same send as an ordinary reply, date-picker
reply, call-offer reply, complaint acknowledgement or escalation acknowledgement, including when
text or a readable photo accompanies the note. Existing opt-out and thread-muting controls still
apply. Safety lines and the emergency bridge carry no extra voice-note bubble; Ben handles the
emergency in person. The intake and saved-turn regressions are in
`apps/worker/src/customer-media.test.ts`; single-send and complaint fallback regressions are in
`packages/agents/src/currentness.test.ts`.
After offer acceptance, an untranscribed voice note is visible in his
thread so he can choose how to follow up himself. Readable text accompanying an unavailable attachment
continues through the existing subject handling, including refund, complaint and regulated-work holds
and notifications, before the attachment fallback is added. A customer who sends no photo follows
the existing text journey.

A `customer_media_review` exception alone does not establish a copy failure: stored media can
still require Ben's review. Worker logs report `about: "customer media import"` with the turn and
document ids and the failed stage (`storage`, `download`, `validation`, `put`, or `verification`).
Download failures also name a `reason`: `http_status` beside the provider's `status`, `too_large`,
`timeout`, `network` (with Node's code for the connection where it gives one, such as
`network:UND_ERR_SOCKET`), `redirect_refused` and the other refusals of a provider's answer, or
`unexpected`. Logs omit provider URLs, response bodies and credentials. `too_large` is the
customer's file, not a setting. For other WhatsApp download failures check the worker's
`TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`;
for email download failures check its `RESEND_API_KEY` and inbound attachment API access;
for put or verification failures check its `OBJECT_STORAGE_*` settings in
[deploy.md](deploy.md#accounts-and-variables) and bucket read/write permissions.

The scripted `customer-photo-video-readable` V1 journey proves storage and job binding, with API
regressions proving authorized readable objects and existing media components rendering videos.
Its video fixture is a synthetic MP4 header, not a playback sample.

Give the key access to PUT, GET and HEAD objects in that bucket. Keep the bucket private. Configure
bucket CORS to allow the deployed web origin to PUT and GET, with the `content-type` and
`x-amz-checksum-sha256` headers. Upload and read grants expire after ten minutes. An upload URL is
signed for the declared type, size and SHA-256, so the bucket refuses any other body. The browser
uploads bytes directly to the bucket, then asks the API to confirm: the API checks the object's size
with a HEAD before reading it back, verifies the content hash, then records `document.stored` in the
same business transaction as the durability change. A failed upload can be retried with the same
file; asking again for a file already confirmed `stored` returns that document with no upload URL. Completion, the signature and receipts count only documents confirmed `stored`, so a pending
upload cannot satisfy them and the bucket is not read again; with the memory store the bytes are read
back and hashed instead. A read link is minted only for a confirmed document.

With no variables, tests and local runs use the in-memory store, and only then does the API mount its
token routes. Those objects are lost on restart and their rows remain `local_only`. A partial or
invalid configuration refuses store initialization, naming each missing variable, and so does a
`NODE_ENV=production` host with none set. This adapter does not provision a bucket or credentials.

Pass `documentStoreFromObjectStore(store)` to the existing invoice PDF writer to share a configured
store with the API, or use `documentStoreFromEnv` on a separate worker. Tests inject the memory store
or a fake HTTP transport and never use provider credentials.
