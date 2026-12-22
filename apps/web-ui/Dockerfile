# The web app (D12): a static Nuxt build (ssr: false) served by Nitro, which
# also proxies /api/** to the server on the Docker network so the browser and
# Cloudflare Access see one hostname. The proxy targets are fixed at build time
# by Nuxt's routeRules, so they're build arguments. /api/stable/** goes to
# Stable and /api/reins/** to Reins, which the server answers until each is
# deployed on its own.
FROM node:26-bookworm-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Same version as "packageManager" in package.json
RUN npm install -g pnpm@12.15.0

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches patches
# All of it, not just package.json: Vite reads base.json when bundling core and contracts
COPY packages/shared/tsconfig packages/shared/tsconfig
# The shell is built from its module layers (apps/*-ui, packages/frontend/ui), each its own package
COPY apps/design-ui/package.json apps/design-ui/
COPY apps/factory-ui/package.json apps/factory-ui/
COPY apps/library-ui/package.json apps/library-ui/
COPY apps/reins-ui/package.json apps/reins-ui/
COPY apps/stable-ui/package.json apps/stable-ui/
COPY packages/frontend/ui/package.json packages/frontend/ui/
COPY packages/shared/contracts/package.json packages/shared/contracts/
COPY packages/shared/core/package.json packages/shared/core/
COPY packages/shared/stable-protocol/package.json packages/shared/stable-protocol/
COPY apps/web-ui/package.json apps/web-ui/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --filter @corral/web-ui...

COPY apps/design-ui apps/design-ui
COPY apps/factory-ui apps/factory-ui
COPY apps/library-ui apps/library-ui
COPY apps/reins-ui apps/reins-ui
COPY apps/stable-ui apps/stable-ui
COPY packages/frontend/ui packages/frontend/ui
COPY packages/shared/contracts packages/shared/contracts
COPY packages/shared/core packages/shared/core
COPY packages/shared/stable-protocol packages/shared/stable-protocol
COPY apps/web-ui apps/web-ui

ARG CORRAL_SERVER_URL=http://server:4100
ENV CORRAL_SERVER_URL=$CORRAL_SERVER_URL
ARG CORRAL_STABLE_URL=
ENV CORRAL_STABLE_URL=$CORRAL_STABLE_URL
ARG CORRAL_REINS_URL=
ENV CORRAL_REINS_URL=$CORRAL_REINS_URL
ARG CORRAL_LIBRARY_URL=
ENV CORRAL_LIBRARY_URL=$CORRAL_LIBRARY_URL
ARG CORRAL_DESIGN_URL=
ENV CORRAL_DESIGN_URL=$CORRAL_DESIGN_URL
RUN pnpm --filter @corral/web-ui build

FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /app/apps/web-ui/.output ./.output
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
EXPOSE 3000
USER node
CMD ["node", ".output/server/index.mjs"]
