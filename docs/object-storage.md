# Object storage

Job photos, receipt photos, signatures and invoice PDFs use the S3-compatible adapter in
`packages/money`. No new document kinds are introduced. The API grants uploads only to the job's
current lead, within their business; the desk and the assignee receive short-lived read links through
the existing job record and receipt cards.

Set all four variables together on the API host and any worker writing invoice PDFs:

| Variable                       | Value                                                                      |
| ------------------------------ | -------------------------------------------------------------------------- |
| `FILE_STORE_ENDPOINT`          | HTTPS origin of the S3 service, with no bucket, path, query or credentials |
| `FILE_STORE_BUCKET`            | Private bucket name                                                        |
| `FILE_STORE_ACCESS_KEY_ID`     | Bucket access key                                                          |
| `FILE_STORE_SECRET_ACCESS_KEY` | Bucket secret                                                              |
| `FILE_STORE_REGION`            | Bucket region for Hetzner; `auto` for Cloudflare R2 (the default)          |

Give the key access to PUT, GET and HEAD objects in that bucket. Keep the bucket private. Configure
bucket CORS to allow the deployed web origin to PUT and GET, with the `content-type` header. Upload
and read grants expire after ten minutes. The browser uploads bytes directly to the bucket, then
asks the API to confirm: the API verifies the content hash before recording `document.stored` in the
same business transaction as the durability change. A failed upload can be retried with the same
file. Completion checks the photo bytes and hash, so a pending document cannot satisfy its photo gate.

With no variables, local runs use the in-memory store and its token routes on the API. Those objects
are lost on restart and their rows remain `local_only`. A partial or invalid configuration refuses
store initialization. Production hosting must supply the complete configuration; this adapter does
not provision a bucket or credentials.

Pass `documentStoreFromObjectStore(store)` to the existing invoice PDF writer to share a configured
store with the API, or use `documentStoreFromEnv` on a separate worker. Tests inject the memory store
or a fake HTTP transport and never use provider credentials.
