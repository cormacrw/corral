# Reins (D36): the agent app's server. Juno's conversations and turns, on
# Stable's runners, with every app's tools. Node runs the TypeScript directly,
# so there is no build step: only its workspace packages are installed.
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
COPY packages/reins/package.json packages/reins/
COPY packages/stable/package.json packages/stable/
COPY apps/reins/package.json apps/reins/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @corral/reins-service...

COPY packages/app-tools packages/app-tools
COPY packages/contracts packages/contracts
COPY packages/core packages/core
COPY packages/db packages/db
COPY packages/reins packages/reins
COPY packages/stable packages/stable
COPY apps/reins apps/reins

# Everything environment-specific is configuration (D12); see docker-compose.yml
ENV NODE_ENV=production
ENV CORRAL_REINS_HOST=0.0.0.0
ENV CORRAL_REINS_PORT=4400
# Last, so a new SHA changes no layer that needs rebuilding
ARG CORRAL_BUILD_SHA=development
ENV CORRAL_BUILD_SHA=$CORRAL_BUILD_SHA
EXPOSE 4400
USER node
WORKDIR /app/apps/reins
CMD ["node", "src/index.ts"]
