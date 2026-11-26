# The Corral MCP gateway (D37): every app's agent tools for agents outside
# Corral, for a Corral token. Node runs the TypeScript directly, so there is
# no build step: only its workspace packages are installed.
FROM node:26-bookworm-slim
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Same version as "packageManager" in package.json
RUN npm install -g pnpm@12.15.0

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches patches
COPY packages/shared/tsconfig/package.json packages/shared/tsconfig/
COPY packages/backend/app-tools/package.json packages/backend/app-tools/
COPY packages/backend/db/package.json packages/backend/db/
COPY packages/backend/mcp-tokens/package.json packages/backend/mcp-tokens/
COPY packages/backend/stable/package.json packages/backend/stable/
COPY packages/shared/contracts/package.json packages/shared/contracts/
COPY packages/shared/core/package.json packages/shared/core/
COPY packages/shared/stable-protocol/package.json packages/shared/stable-protocol/
COPY apps/mcp-svc/package.json apps/mcp-svc/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @corral/mcp-svc...

COPY packages/backend/app-tools packages/backend/app-tools
COPY packages/backend/db packages/backend/db
COPY packages/backend/mcp-tokens packages/backend/mcp-tokens
COPY packages/backend/stable packages/backend/stable
COPY packages/shared/contracts packages/shared/contracts
COPY packages/shared/core packages/shared/core
COPY packages/shared/stable-protocol packages/shared/stable-protocol
COPY apps/mcp-svc apps/mcp-svc

# Everything environment-specific is configuration (D12); see docker-compose.yml
ENV NODE_ENV=production
ENV CORRAL_MCP_HOST=0.0.0.0
ENV CORRAL_MCP_PORT=4500
# Last, so a new SHA changes no layer that needs rebuilding
ARG CORRAL_BUILD_SHA=development
ENV CORRAL_BUILD_SHA=$CORRAL_BUILD_SHA
EXPOSE 4500
USER node
WORKDIR /app/apps/mcp-svc
CMD ["node", "src/main.ts"]
