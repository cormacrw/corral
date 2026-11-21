# Stable (D34): the runner network's hub. Every runner dials it and every app
# (Factory, Docs, …) attaches to it. Node runs the TypeScript directly, so
# there is no build step: only its workspace packages are installed.
FROM node:26-bookworm-slim
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Same version as "packageManager" in package.json
RUN npm install -g pnpm@12.15.0

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches patches
COPY packages/tsconfig/package.json packages/tsconfig/
COPY packages/stable/package.json packages/stable/
COPY apps/stable/package.json apps/stable/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @corral/stable-service...

COPY packages/stable packages/stable
COPY apps/stable apps/stable

# Everything environment-specific is configuration (D12); see docker-compose.yml
ENV NODE_ENV=production
ENV CORRAL_STABLE_HOST=0.0.0.0
ENV CORRAL_STABLE_PORT=4300
ENV CORRAL_STABLE_DATA_DIR=/data/stable
# Must exist owned by node, or Docker creates the volume's mount point as root
# and enrolled machines can't be saved
RUN mkdir -p /data/stable && chown node:node /data/stable
VOLUME ["/data/stable"]
# Last, so a new SHA changes no layer that needs rebuilding
ARG CORRAL_BUILD_SHA=development
ENV CORRAL_BUILD_SHA=$CORRAL_BUILD_SHA
EXPOSE 4300
USER node
WORKDIR /app/apps/stable
CMD ["node", "src/index.ts"]
