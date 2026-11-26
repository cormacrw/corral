# The control plane (D12). Node runs the TypeScript directly, so there is
# no build step: only the server's workspace packages are installed.
FROM node:26-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Same version as "packageManager" in package.json
RUN npm install -g pnpm@12.15.0

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches patches
COPY packages/shared/tsconfig/package.json packages/shared/tsconfig/
COPY apps/library-svc/package.json apps/library-svc/
COPY apps/mcp-svc/package.json apps/mcp-svc/
COPY apps/reins-svc/package.json apps/reins-svc/
COPY packages/backend/app-tools/package.json packages/backend/app-tools/
COPY packages/backend/db/package.json packages/backend/db/
COPY packages/backend/mcp-tokens/package.json packages/backend/mcp-tokens/
COPY packages/backend/stable/package.json packages/backend/stable/
COPY packages/shared/contracts/package.json packages/shared/contracts/
COPY packages/shared/core/package.json packages/shared/core/
COPY packages/shared/stable-protocol/package.json packages/shared/stable-protocol/
COPY apps/factory-svc/package.json apps/factory-svc/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @corral/factory-svc...

COPY apps/library-svc apps/library-svc
COPY apps/mcp-svc apps/mcp-svc
COPY apps/reins-svc apps/reins-svc
COPY packages/backend/app-tools packages/backend/app-tools
COPY packages/backend/db packages/backend/db
COPY packages/backend/mcp-tokens packages/backend/mcp-tokens
COPY packages/backend/stable packages/backend/stable
COPY packages/shared/contracts packages/shared/contracts
COPY packages/shared/core packages/shared/core
COPY packages/shared/stable-protocol packages/shared/stable-protocol
COPY apps/factory-svc apps/factory-svc

# Everything environment-specific is configuration (D12); see docker-compose.yml
ENV NODE_ENV=production
ENV CORRAL_SERVER_HOST=0.0.0.0
ENV CORRAL_SERVER_PORT=4100
ENV CORRAL_SERVER_DATA_DIR=/data/server
# Must exist owned by node here, or Docker creates the volume's mount point
# as root and the server can't write blobs or transcripts
RUN mkdir -p /data/server && chown node:node /data/server
VOLUME ["/data/server"]
# Last, so a new SHA changes no layer that needs rebuilding
ARG CORRAL_BUILD_SHA=development
ENV CORRAL_BUILD_SHA=$CORRAL_BUILD_SHA
EXPOSE 4100
USER node
WORKDIR /app/apps/factory-svc
CMD ["node", "src/main.ts"]
