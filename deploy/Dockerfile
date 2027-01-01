# One deployment image. Each Railway service picks its command: API, worker, or
# serving the static web build. The API's pre-deploy command runs the migration
# and the business bootstrap; the staging seed and the operator's one-off
# commands are run from a service shell.
# Secrets are not baked in. The publishable Clerk key is public and is read
# while the web app is built.

FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@12.9.1 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/website/package.json apps/website/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/agents/package.json packages/agents/package.json
COPY packages/comms/package.json packages/comms/package.json
COPY packages/compliance/package.json packages/compliance/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/desk/package.json packages/desk/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/evals/package.json packages/evals/package.json
COPY packages/identity/package.json packages/identity/package.json
COPY packages/money/package.json packages/money/package.json
COPY packages/orchestration/package.json packages/orchestration/package.json
COPY packages/quoting/package.json packages/quoting/package.json
COPY packages/scheduling/package.json packages/scheduling/package.json
COPY packages/telemetry/package.json packages/telemetry/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN pnpm install --frozen-lockfile
COPY . .
ARG VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_API_BASE_URL=
# PostHog's project key is public and optional; with none the app sends no analytics.
ARG VITE_POSTHOG_KEY
ENV VITE_POSTHOG_KEY=$VITE_POSTHOG_KEY
ARG VITE_POSTHOG_HOST
ENV VITE_POSTHOG_HOST=$VITE_POSTHOG_HOST
# Only the live build counts: production sets WEBSITE_INDEXABLE to true, staging never does, and the
# website reads the same word for the same reason.
ARG WEBSITE_INDEXABLE
ENV VITE_ANALYTICS_LIVE=$WEBSITE_INDEXABLE
RUN test -n "$VITE_CLERK_PUBLISHABLE_KEY"
RUN pnpm web:build
# The website is written at build time from these names; the build stops if one the pages need is
# missing. The key is public, and without it the pages count no visits.
ARG WEBSITE_ADDRESS
ARG SITE_ADDRESS
ARG WEBSITE_BRAND_NAME
ARG WEBSITE_STREET_ADDRESS
ARG WEBSITE_PROFILE_URL
ARG WEBSITE_INSTAGRAM_URL
ARG WEBSITE_MAIN_NUMBER
ARG WEBSITE_BUSINESS_ID
ARG WEBSITE_POSTHOG_KEY
ARG WEBSITE_POSTHOG_HOST
ARG WEBSITE_INDEXABLE
RUN node_modules/.bin/tsx apps/website/src/build.ts /app/site
RUN node tools/bundle-server.mjs /app/dist

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# ffmpeg reads a gallery video's first frame for its poster (packages/orchestration/src/video-poster.ts).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@12.9.1 --activate \
 && groupadd --gid 10001 handy \
 && useradd --uid 10001 --gid handy --home-dir /app --no-create-home --shell /usr/sbin/nologin handy
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/website/package.json apps/website/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/agents/package.json packages/agents/package.json
COPY packages/comms/package.json packages/comms/package.json
COPY packages/compliance/package.json packages/compliance/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/desk/package.json packages/desk/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/evals/package.json packages/evals/package.json
COPY packages/identity/package.json packages/identity/package.json
COPY packages/money/package.json packages/money/package.json
COPY packages/orchestration/package.json packages/orchestration/package.json
COPY packages/quoting/package.json packages/quoting/package.json
COPY packages/scheduling/package.json packages/scheduling/package.json
COPY packages/telemetry/package.json packages/telemetry/package.json
COPY packages/ui/package.json packages/ui/package.json
# The bundle imports npm packages by name. A hoisted linker puts them where
# Node resolves them, next to the bundle. The dev install stays isolated.
# pnpm 12 reads the linker from the workspace file, not from .npmrc.
RUN printf '\nnodeLinker: hoisted\n' >> /app/pnpm-workspace.yaml && pnpm install --frozen-lockfile --prod
COPY --from=build /app/dist /app/dist
COPY packages/db/migrations /app/migrations
COPY --from=build /app/apps/web/dist /srv/web
COPY --from=build /app/site /srv/site
COPY deploy/railway/web.mjs /app/deploy/railway/web.mjs
ENV NODE_ENV=production
ENV HANDY_HOST=production
ENV HANDY_MIGRATIONS_DIR=/app/migrations
USER handy
CMD ["node", "--import", "./dist/telemetry.js", "dist/api.js"]
