FROM node:24-bookworm-slim
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN corepack enable && corepack prepare pnpm@12.9.1 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/website/package.json apps/website/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages ./packages
COPY tools/staging-demo ./tools/staging-demo
RUN pnpm install --frozen-lockfile \
 && pnpm exec playwright install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/*
USER node
ENV NODE_ENV=production
# tsx is started directly, not through `pnpm staging:demo`. Before a script, pnpm 12 re-checks the
# install, and here it tries to rebuild node_modules as the node user, which cannot write it
# (ERR_PNPM_PACKAGE_MANAGER_REMOVE_MODULES_DIR); the run then goes on against an install pnpm calls out of sync.
RUN node_modules/.bin/tsx tools/staging-demo/cli.ts --cron \
 && node --input-type=module -e 'import { chromium } from "@playwright/test"; const browser = await chromium.launch(); await browser.close();'
CMD ["timeout", "--kill-after=15s", "55m", "node_modules/.bin/tsx", "tools/staging-demo/cli.ts", "--cron"]
