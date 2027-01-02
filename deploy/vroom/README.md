# The routing sidecar

VROOM v1.15 behind `vroom-express`, built from source by `deploy/vroom/Dockerfile` with the settings
in `config.yml`. Its Railway service is declared in `deploy/railway/services.ts` and each
environment's `railway.ts`. TECHNICAL-DECISIONS.md
decision 15 chose VROOM, and decision 19 makes it a private service.

- **Private network only.** The service has no public domain. The worker reaches it at
  `http://vroom.railway.internal:3000`, set as `HANDY_VROOM_URL` on the worker. The client
  (`packages/orchestration/src/vroom.ts`) refuses any host that is not loopback, a private network
  (Railway's `*.railway.internal` included), or a host named in `HANDY_VROOM_ALLOWED_HOSTS`. The
  sidecar is sent matrix indices and seconds, never a location.
- **Matrices come in with each request.** The worker builds the drive times from its own travel
  provider (`driveMinutes`): the drive cache first, then the self-hosted OSRM table
  (`HANDY_OSRM_URL`) while `allocation.strategy` names a packer strategy, otherwise the local
  estimate. Under `as_built`, or with no URL set, the table is never asked. VROOM orders the day and
  looks no road up itself.
- **Without it, nothing stops.** When `HANDY_VROOM_URL` is unset, or the sidecar fails, suggested
  days fall back to the estimate (`packages/orchestration/src/suggest-slots.ts`).
- **A person deploys it.** Agents write this config and never deploy it.

## The wrapper's lockfile and patch

The vroom-express tag ships no lockfile, so `vroom-express.package-lock.json` pins what `npm ci`
installs in the image. When `VROOM_EXPRESS_RELEASE` changes, regenerate it in a clone of the new tag
with `npm install --package-lock-only --ignore-scripts` and copy it here.

The tag runs VROOM through a shell, and Node 24 prints a deprecation warning to stderr the first
time it does, which production logs as an error on every start. The image applies
`vroom-express-spawn-without-shell.patch`, which runs VROOM directly; its header says what it
changes. When `VROOM_EXPRESS_RELEASE` changes, make the same change in a clone of the new tag and
save `git diff` below the header, or delete the patch and its two Dockerfile lines if the new tag
no longer uses a shell.

## Checking the image

`.github/workflows/vroom.yml` builds the image and runs `tools/vroom-check.mjs` against it whenever
this folder, the check or the recorded answers below change. The check starts the sidecar, makes
the health probe Railway makes at each start, sends every recorded problem and expects the recorded
answer, and fails if the sidecar writes anything to stderr. To run it against a sidecar built as
below, from the vroom-express clone:

```
node <repo>/tools/vroom-check.mjs http://127.0.0.1:3000/ <repo>/packages/orchestration/src/fixtures/vroom-solution.json <repo>/apps/worker/src/fixtures/vroom-quote-journeys.json -- env PATH=$P/src/vroom/bin:$PATH NODE_ENV=production node -r $P/loopback.cjs src/index.js
```

## Recorded answers for the tests

The tests never call the sidecar. They answer from real vroom-express answers recorded for their
own invented problems, matrix indices and seconds only: `packages/orchestration/src/fixtures/vroom-solution.json`
and `apps/worker/src/fixtures/vroom-quote-journeys.json`. A test's fake answers only a request that
is exactly one recorded there, so a changed problem fails and names itself until it is recorded.

They were recorded from VROOM v1.15.0 behind vroom-express v0.12.0 with `config.yml`, built from
the same tags as the Dockerfile but without Docker or root, in a prefix outside the repository. The
patch above changes how VROOM is started, not what it answers:

```
P=~/opt/vroom-build
git clone --branch v1.15.0 --depth 1 --recurse-submodules https://github.com/VROOM-Project/vroom.git $P/src/vroom
git clone --branch v0.12.0 --depth 1 https://github.com/VROOM-Project/vroom-express.git $P/src/vroom-express
# Into $P/prefix: asio 1.28.0's headers; glpk 5.0 (./configure --disable-shared CFLAGS=-std=gnu17);
# OpenSSL 3.0.15 (./Configure no-shared no-tests --libdir=lib, make install_sw).
# VROOM's makefile reads neither CPPFLAGS nor LDFLAGS and looks for /usr/include/glpk.h, so the
# prefix is passed as make variables; VROOM's source is not changed.
make -C $P/src/vroom/src -j8 CXX="g++ -I$P/prefix/include -L$P/prefix/lib" GLPK_HEADER=$P/prefix/include/glpk.h
cd $P/src/vroom-express && git apply <repo>/deploy/vroom/vroom-express-spawn-without-shell.patch
npm install --omit=dev --ignore-scripts && cp <repo>/deploy/vroom/config.yml .
# vroom-express listens on every interface; this preload binds it to 127.0.0.1 instead.
cat > $P/loopback.cjs <<'JS'
const net = require('net');
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, ...rest) {
  if (typeof port !== 'number') return listen.call(this, port, ...rest);
  return listen.call(this, port, '127.0.0.1', ...rest.filter((arg) => typeof arg === 'function'));
};
JS
PATH=$P/src/vroom/bin:$PATH NODE_ENV=production node -r $P/loopback.cjs src/index.js
```

Then, from the repository, with the sidecar on port 3000:

```
node tools/vroom-record.mjs http://127.0.0.1:3000 packages/orchestration/src/fixtures/vroom-solution.json apps/worker/src/fixtures/vroom-quote-journeys.json
pnpm exec prettier --write packages/orchestration/src/fixtures/vroom-solution.json apps/worker/src/fixtures/vroom-quote-journeys.json
```

The recorder asks only a sidecar on this machine and keeps each answer verbatim, `computing_times`
included. A new problem is added to a fixture's `exchanges` with its request, then recorded.
