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
COPY packages/tsconfig/package.json packages/tsconfig/
COPY packages/app-tools/package.json packages/app-tools/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/mcp-gateway/package.json packages/mcp-gateway/
COPY packages/stable/package.json packages/stable/
COPY apps/mcp/package.json apps/mcp/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @corral/mcp-service...

COPY packages/app-tools packages/app-tools
COPY packages/contracts packages/contracts
COPY packages/core packages/core
COPY packages/db packages/db
COPY packages/mcp-gateway packages/mcp-gateway
COPY packages/stable packages/stable
COPY apps/mcp apps/mcp

# Everything environment-specific is configuration (D12); see docker-compose.yml
ENV NODE_ENV=production
ENV CORRAL_MCP_HOST=0.0.0.0
ENV CORRAL_MCP_PORT=4500
# Last, so a new SHA changes no layer that needs rebuilding
ARG CORRAL_BUILD_SHA=development
ENV CORRAL_BUILD_SHA=$CORRAL_BUILD_SHA
EXPOSE 4500
USER node
WORKDIR /app/apps/mcp
CMD ["node", "src/index.ts"]
