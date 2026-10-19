# The routing sidecar

VROOM v1.15 behind `vroom-express`, built from source by `deploy/vroom/Dockerfile` with the settings
in `config.yml`. Its Railway service config is `deploy/railway/vroom.json`. TECHNICAL-DECISIONS.md
decision 15 chose VROOM, and decision 19 makes it a private service.

- **Private network only.** The service has no public domain. The worker reaches it at
  `http://vroom.railway.internal:3000`, set as `HANDY_VROOM_URL` on the worker. The client
  (`packages/orchestration/src/vroom.ts`) refuses any host that is not loopback, a private network
  (Railway's `*.railway.internal` included), or a host named in `HANDY_VROOM_ALLOWED_HOSTS`. The
  sidecar is sent matrix indices and seconds, never a location.
- **Matrices come in with each request.** The worker builds the drive times from its own travel
  provider: the self-hosted OSRM table (`HANDY_OSRM_URL`), or the local estimate when that is not
  set. VROOM orders the day and looks no road up itself.
- **Without it, nothing stops.** When `HANDY_VROOM_URL` is unset, or the sidecar fails, suggested
  days fall back to the estimate (`packages/orchestration/src/suggest-slots.ts`).
- **A person deploys it.** Agents write this config and never deploy it.
