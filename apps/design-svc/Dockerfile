# Design (D41): each project's component catalog. It places catalog builds on
# Stable's runners, keeps their bundles and serves them sandboxed. Node runs
# the TypeScript directly, so there is no build step.
FROM node:26-bookworm-slim
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Same version as "packageManager" in package.json
RUN npm install -g pnpm@12.15.0

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches patches
COPY packages/shared/tsconfig/package.json packages/shared/tsconfig/
COPY packages/backend/db/package.json packages/backend/db/
COPY packages/backend/stable/package.json packages/backend/stable/
COPY packages/shared/contracts/package.json packages/shared/contracts/
COPY packages/shared/core/package.json packages/shared/core/
COPY packages/shared/stable-protocol/package.json packages/shared/stable-protocol/
COPY apps/design-svc/package.json apps/design-svc/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @corral/design-svc...

COPY packages/backend/db packages/backend/db
COPY packages/backend/stable packages/backend/stable
COPY packages/shared/contracts packages/shared/contracts
COPY packages/shared/core packages/shared/core
COPY packages/shared/stable-protocol packages/shared/stable-protocol
COPY apps/design-svc apps/design-svc

# Everything environment-specific is configuration (D12); see docker-compose.yml
ENV NODE_ENV=production
ENV CORRAL_DESIGN_HOST=0.0.0.0
ENV CORRAL_DESIGN_PORT=4700
ENV CORRAL_DESIGN_DATA_DIR=/data/design
RUN mkdir -p /data/design && chown node:node /data/design
# Last, so a new SHA changes no layer that needs rebuilding
ARG CORRAL_BUILD_SHA=development
ENV CORRAL_BUILD_SHA=$CORRAL_BUILD_SHA
EXPOSE 4700
USER node
WORKDIR /app/apps/design-svc
CMD ["node", "src/main.ts"]
