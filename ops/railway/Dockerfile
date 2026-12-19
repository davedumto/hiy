# The relay for Railway. Build context is the staged folder `ops/railway/stage.sh` makes: relay/ and contracts/deployments/ only.
FROM node:24-bookworm-slim
# better-sqlite3 has a prebuilt binary for most setups; these are for when it has to be compiled.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app/relay
COPY relay/package.json relay/package-lock.json ./
RUN npm ci
COPY relay/ ./
COPY contracts/deployments /app/contracts/deployments
# Testnet only. See docs/ops/hosting.md for why this is not NODE_ENV=production.
ENV NODE_ENV=development HOST=0.0.0.0 HIY_DB_PATH=/data/relay.sqlite
EXPOSE 8787
CMD ["npx", "tsx", "src/server/main.ts"]
