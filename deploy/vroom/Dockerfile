# The routing sidecar: VROOM behind vroom-express (TECHNICAL-DECISIONS.md decisions 15 and 19).
#
# Private network only. The service is never given a public domain: matrix indices and durations reach it
# only from the worker, over Railway's private network (vroom.railway.internal:3000). No routing
# engine runs in this container. Every request carries its own duration matrix, built by the
# worker's travel provider (the self-hosted OSRM table or the local estimate), so VROOM solves the
# order of the day and never looks a road up itself.
#
# Built from source at pinned releases rather than taken from a third-party image, so what runs is
# exactly the tagged code. Deployed by a person through Railway, never by an agent.

ARG VROOM_RELEASE=v1.15.0
ARG VROOM_EXPRESS_RELEASE=v0.12.0

# Debian trixie in both stages: VROOM v1.15 includes <format>, which needs GCC 13 or newer, and
# bookworm ships GCC 12. The runtime matches so the binary finds the C++ library it was built with.
FROM debian:trixie-slim AS build
ARG VROOM_RELEASE
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates git libasio-dev libglpk-dev libssl-dev pkg-config \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --branch "${VROOM_RELEASE}" --depth 1 --recurse-submodules https://github.com/VROOM-Project/vroom.git \
  && make -C vroom/src -j"$(nproc)"

FROM node:24-trixie-slim AS runtime
ARG VROOM_EXPRESS_RELEASE
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git libglpk40 libssl3t64 \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/vroom/bin/vroom /usr/local/bin/vroom
WORKDIR /vroom-express
# The tag ships no lockfile, and npm ci refuses to install without one. This one was generated from
# the tag's own package.json; regenerate it when VROOM_EXPRESS_RELEASE changes (README.md).
COPY deploy/vroom/vroom-express.package-lock.json /tmp/package-lock.json
# The tag runs VROOM through a shell, which Node 24 warns about on stderr at the first solve, and
# the host logs stderr as errors. The patch runs VROOM directly; its header says what it changes.
COPY deploy/vroom/vroom-express-spawn-without-shell.patch /tmp/spawn-without-shell.patch
RUN git clone --branch "${VROOM_EXPRESS_RELEASE}" --depth 1 https://github.com/VROOM-Project/vroom-express.git . \
  && git apply /tmp/spawn-without-shell.patch \
  && cp /tmp/package-lock.json package-lock.json \
  && npm ci --omit=dev --ignore-scripts \
  && apt-get purge -y git && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY deploy/vroom/config.yml /vroom-express/config.yml
RUN useradd --uid 10002 --create-home vroom && chown -R vroom /vroom-express
USER vroom
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "src/index.js"]
