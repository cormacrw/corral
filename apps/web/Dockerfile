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
COPY packages/tsconfig packages/tsconfig
COPY packages/stable/package.json packages/stable/
COPY packages/core/package.json packages/core/
COPY packages/contracts/package.json packages/contracts/
COPY apps/web/package.json apps/web/
# The shell is built from its module layers (layers/*), each its own package
COPY layers/ui/package.json layers/ui/
COPY layers/stable/package.json layers/stable/
COPY layers/factory/package.json layers/factory/
COPY layers/reins/package.json layers/reins/
COPY layers/library/package.json layers/library/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --filter @corral/web...

COPY packages/stable packages/stable
COPY packages/core packages/core
COPY packages/contracts packages/contracts
COPY layers layers
COPY apps/web apps/web

ARG CORRAL_SERVER_URL=http://server:4100
ENV CORRAL_SERVER_URL=$CORRAL_SERVER_URL
ARG CORRAL_STABLE_URL=
ENV CORRAL_STABLE_URL=$CORRAL_STABLE_URL
ARG CORRAL_REINS_URL=
ENV CORRAL_REINS_URL=$CORRAL_REINS_URL
ARG CORRAL_LIBRARY_URL=
ENV CORRAL_LIBRARY_URL=$CORRAL_LIBRARY_URL
RUN pnpm --filter @corral/web build

FROM node:26-bookworm-slim
WORKDIR /app
COPY --from=build /app/apps/web/.output ./.output
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
EXPOSE 3000
USER node
CMD ["node", ".output/server/index.mjs"]
