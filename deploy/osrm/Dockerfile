# Our own road table: OSRM for the service area, on the private network beside vroom.
#
# Private network only. The service has no public domain: the api and the worker reach it at
# osrm.railway.internal:5000 (`HANDY_OSRM_URL`), so asking for a drive sends no job location to any
# outside company. It answers the table service only (`/table/v1/driving/...`): a drive in minutes and
# metres between up to 100 places. The client (packages/orchestration/src/travel.ts) refuses a host
# that is not loopback, a private network or `*.railway.internal`, and sends only coordinates rounded
# to a cell of about a kilometre.
#
# The map is the OpenStreetMap extract of the service area, taken when the image is built: rebuild the
# image to refresh it. Built from the project's pinned release rather than a third-party image tag.
# Deployed by a person through Railway, never by an agent.

ARG OSRM_RELEASE=v5.27.1
ARG AREA_EXTRACT=https://download.geofabrik.de/europe/great-britain/england/east-midlands-latest.osm.pbf

FROM ghcr.io/project-osrm/osrm-backend:${OSRM_RELEASE} AS build
ARG AREA_EXTRACT
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /data
RUN curl --fail --location --silent --show-error --output area.osm.pbf "${AREA_EXTRACT}" \
  && osrm-extract --profile /opt/car.lua area.osm.pbf \
  && osrm-partition area.osrm \
  && osrm-customize area.osrm \
  && rm area.osm.pbf

FROM ghcr.io/project-osrm/osrm-backend:${OSRM_RELEASE}
COPY --from=build /data /data
ENV PORT=5000
EXPOSE 5000
# Railway runs a start command without a shell, so the port comes from the shell form here.
CMD osrm-routed --algorithm mld --port "${PORT}" --max-table-size 100 /data/area.osrm
