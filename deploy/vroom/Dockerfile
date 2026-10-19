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

FROM debian:bookworm-slim AS build
ARG VROOM_RELEASE
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates git libasio-dev libglpk-dev libssl-dev pkg-config \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --branch "${VROOM_RELEASE}" --depth 1 --recurse-submodules https://github.com/VROOM-Project/vroom.git \
  && make -C vroom/src -j"$(nproc)"

FROM node:24-bookworm-slim AS runtime
ARG VROOM_EXPRESS_RELEASE
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git libglpk40 libssl3 \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/vroom/bin/vroom /usr/local/bin/vroom
WORKDIR /vroom-express
RUN git clone --branch "${VROOM_EXPRESS_RELEASE}" --depth 1 https://github.com/VROOM-Project/vroom-express.git . \
  && npm ci --omit=dev --ignore-scripts \
  && apt-get purge -y git && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY deploy/vroom/config.yml /vroom-express/config.yml
RUN useradd --uid 10002 --create-home vroom && chown -R vroom /vroom-express
USER vroom
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "src/index.js"]
