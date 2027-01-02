# Our own road table: OSRM for the service area (Nottingham, Erewash and the roads round them).
#
# Private network only: nothing outside may reach it. The api and the worker would reach it at
# `HANDY_OSRM_URL`, and the client (packages/orchestration/src/travel.ts) sends it only coordinates
# rounded to a cell of about a kilometre, and only while `allocation.strategy` is not `as_built`. It
# answers the table service (`/table/v1/driving/...`): drives in seconds and metres between up to 100
# places.
#
# Built from the project's pinned OSRM release and a pinned map, so every build is the same table.

ARG OSRM_RELEASE=v5.27.1

# The map: Geofabrik's OpenStreetMap extracts of the three counties the service area and the roads
# between its towns lie in, as they stood on 1 January 2026. `map.md5` names each file and its
# checksum. A dated file, never `-latest`: Geofabrik keeps every 1 January extract, while its
# `-latest` paths move when it regroups its regions (the East Midlands file this first named went
# that way). A changed or missing file fails the build. Refresh the map by replacing `map.md5` with
# a newer 1 January's files and checksums (README.md).
FROM debian:trixie-slim AS map
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl osmium-tool \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /map
COPY deploy/osrm/map.md5 map.md5
RUN set -eu; \
  files=$(awk '{ print $2 }' map.md5); \
  for file in $files; do \
    curl --fail --location --silent --show-error --output "$file" \
      "https://download.geofabrik.de/europe/united-kingdom/england/${file%-*}/${file}"; \
  done; \
  md5sum --check --strict map.md5; \
  osmium merge --output area.osm.pbf $files

FROM ghcr.io/project-osrm/osrm-backend:${OSRM_RELEASE} AS build
WORKDIR /data
COPY --from=map /map/area.osm.pbf area.osm.pbf
# osrm-partition writes area.osrm.fileIndex readable by its owner (root) alone, and the server runs
# as nobody, which then cannot map it and never answers: every file is made readable by all, and
# stays owned by root, so the server cannot change the table it serves.
RUN osrm-extract --profile /opt/car.lua area.osm.pbf \
  && osrm-partition area.osrm \
  && osrm-customize area.osrm \
  && rm area.osm.pbf \
  && chmod -R a+rX /data

FROM ghcr.io/project-osrm/osrm-backend:${OSRM_RELEASE}
COPY --from=build /data /data
USER nobody
EXPOSE 5000
CMD ["osrm-routed", "--algorithm", "mld", "--port", "5000", "--max-table-size", "100", "/data/area.osrm"]
