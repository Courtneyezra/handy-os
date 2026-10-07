# Object storage

Job photos, receipt photos, signatures, invoice PDFs and call recordings use the S3-compatible
adapter in `packages/money`; the worker's recording copy is in `docs/deploy.md`. No new document kinds are introduced. The API grants uploads only to the job's
current lead, within their business; the desk and the assignee receive short-lived read links through
the existing job record and receipt cards. A handyman only offered the job sees its photos, never a
receipt or a signature.

The production API and worker, including the worker that stores call recordings, read the
`OBJECT_STORAGE_*` variables (`ENDPOINT`, `BUCKET`, `REGION`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`)
through the production config; [deploy.md](deploy.md) owns their deployment settings. Outside the
production entry points, `objectStoreFromEnv` and `documentStoreFromEnv` read the same settings
under these names, the first four required together:

| Variable                       | Value                                                                      |
| ------------------------------ | -------------------------------------------------------------------------- |
| `FILE_STORE_ENDPOINT`          | HTTPS origin of the S3 service, with no bucket, path, query or credentials |
| `FILE_STORE_BUCKET`            | Private bucket name                                                        |
| `FILE_STORE_ACCESS_KEY_ID`     | Bucket access key                                                          |
| `FILE_STORE_SECRET_ACCESS_KEY` | Bucket secret                                                              |
| `FILE_STORE_REGION`            | Bucket region for Hetzner; `auto` for Cloudflare R2 (the default)          |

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
