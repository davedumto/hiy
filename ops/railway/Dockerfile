# The relay for Railway. Build context is the staged folder `ops/railway/stage.sh` makes: relay/ and contracts/deployments/ only.
FROM node:24-bookworm-slim
# better-sqlite3 has a prebuilt binary for most setups; these are for when it has to be compiled.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app/relay
COPY relay/package.json relay/package-lock.json ./
RUN npm ci
COPY relay/ ./
COPY contracts/deployments /app/contracts/deployments
# Production mode; the testnet-only features come from HIY_NETWORK=testnet (a Railway variable), not from a development flag.
# NODE_ENV is set after `npm ci` on purpose: tsx, which runs the server, is a dev dependency.
ENV NODE_ENV=production HOST=0.0.0.0 HIY_DB_PATH=/data/relay.sqlite
EXPOSE 8787
CMD ["npx", "tsx", "src/server/main.ts"]
