# The road table

OSRM (v5.27) for the service area, built from the OpenStreetMap extract named in `Dockerfile`. Its
Railway service is declared in `deploy/railway/services.ts` and each environment's `railway.ts`.

- **Private network only.** No public domain. The api and the worker reach it at
  `http://osrm.railway.internal:5000`, which is `HANDY_OSRM_URL`. The client
  (`packages/orchestration/src/travel.ts`) refuses a host that is not loopback, a private network,
  `*.railway.internal` or a host the operator names in `HANDY_OSRM_ALLOWED_HOSTS`, before it makes a
  request. It sends only coordinates rounded to a cell of about a kilometre: never a door, a
  postcode, a name or a job.
- **One table feeds everything.** `driveMinutes` reads it, and the day timeline, the day packer's
  fit and the matrices sent to VROOM are all built from that one answer.
- **Off until the allocation strategy is on.** `HANDY_OSRM_URL` is not set in either environment's
  config. Even where it is set, `driveMinutes` uses it only while `allocation.strategy` is not
  `as_built`; otherwise drives stay on the straight-line estimate at 22 mph.
- **Without it, nothing stops.** An unset URL, a refused host, a slow table (3 seconds) or an error
  leaves each drive on the estimate.
- **Refreshing the map.** Rebuild the image: the extract is downloaded at build time.
- **A person deploys it.** Agents write this config and never deploy it. At switch-on, a person sets
  `HANDY_OSRM_URL=http://osrm.railway.internal:5000` on `api` and `worker`.

Memory: the East Midlands extract needs about 1 GB to serve. Choose a larger extract only with a
larger service size.
