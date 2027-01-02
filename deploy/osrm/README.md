# The road table

OSRM (v5.27.1) for the service area, built from a pinned OpenStreetMap map by `Dockerfile`. It
answers the table service (`/table/v1/driving/...`): drives in seconds and metres between up to 100
places. No Railway service is declared for it yet: declaring one creates a paid service at the next
`railway config apply`, so it waits until a person decides to switch road times on.

- **Asked only under a packer strategy.** The client (`packages/orchestration/src/travel.ts`) asks
  the table named by `HANDY_OSRM_URL` only while `allocation.strategy` is not `as_built`. Whatever the
  strategy, a drive is read from the drive cache (`travel_times`) first. Under `as_built` the table is
  never asked: a drive the cache does not hold is the straight-line estimate at 22 mph, whatever the
  URL names. The table's answers are never written to the cache, so switching back to `as_built`
  leaves the cache as it was: drives cached before are still read, and the table has added none.
- **Private network only.** No public domain. The client refuses a host that is not loopback, a
  private network, or one the operator names in `HANDY_OSRM_ALLOWED_HOSTS`, before it makes a
  request. It sends only coordinates rounded to a cell of about a kilometre: never a door, a
  postcode, a name or a job.
- **One table feeds everything.** `driveMinutes` reads it, and the day timeline, the day packer's
  fit and the matrices sent to the routing sidecar (`deploy/vroom`) are all built from that one
  answer.
- **Without it, nothing stops.** An unset URL, a refused host, a slow table (3 seconds) or an error
  leaves each drive on the estimate.
- **A person deploys it.** Agents write this image and never deploy it.

## The map

Geofabrik's extracts of Nottinghamshire, Derbyshire and Leicestershire as they stood on 1 January
2026, merged into one map while the image builds. Those three counties hold the service area and
the roads between its towns. `map.md5` names each file with its checksum, and a changed or missing
file fails the build.

The files are dated, never `-latest`: Geofabrik keeps every 1 January extract, while its `-latest`
paths move when it regroups its regions. The East Midlands file this image first named went that
way, and the build broke.

To refresh the map, take a newer 1 January's files from each county's page under
`https://download.geofabrik.de/europe/united-kingdom/england/`, put their names and the checksums
from the `.md5` file beside each into `map.md5`, and rebuild.

## The Road table workflow

The Road table workflow (`.github/workflows/road-table.yml`) builds this image and the routing
sidecar's, then:

- asks the table for a drive across Nottingham in both directions, and fails if the table or the
  sidecar never answers;
- runs `tools/road-table/prove.ts` against both images, through recording proxies: as_built sends
  the table no request and answers exactly as with no table named; full_days gives the suggested
  day's legs, the placer's added drive and the sidecar's matrix in the table's own minutes, sends the
  sidecar only the table's minutes on the quote path and prices the quote on the days it placed, and
  keeps nothing; back at as_built, the first answers again;
- plays the allocation bench on the table's road times (`--roads`; see
  `tools/allocation-bench/README.md`), each variant in jobs of its own, and fails unless every month
  was played on every seed by every variant once and the switched-off variant never asked the table;
  it prints the road-times table whatever it found, with the difference the switched-off variant
  showed from as_built beside each score, to be read and gating nothing.

It runs by itself on a push to `main` or an `inf/` branch, and on a pull request, that changes
`deploy/osrm`, `deploy/vroom`, `tools/road-table`, the two clients (`packages/orchestration/src/travel.ts`
and `vroom.ts`), the bench's code in `tools/allocation-bench` (not its tests or README), the districts
it places jobs in (`tools/bench/postcodes.ts`) or the workflow itself. The proof and the bench also
read the day plan, the placer, the quote path and the rest of the app, and a change to those does not
start it: run it by hand (Actions, Road table, Run workflow) to check one, and before road times are
switched on.

## Memory

The workflow's proof job prints what the table holds in memory once it has answered
(`docker stats`): size a service from that, and a larger map needs a larger one.
