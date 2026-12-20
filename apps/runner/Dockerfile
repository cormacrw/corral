# A runner on the Stable network (D12, D34), with every app's runner code
# (Factory's today): git, gh, the claude CLI, a headless Chromium for D4
# evidence, and Node/pnpm for the target projects. Agents run inside this
# container, so it is "the user's machine" for D2. The user signs in to
# claude, codex, agy and gh here once with `docker exec`; their configs live on volumes.
FROM node:26-bookworm
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Same version as "packageManager" in package.json
RUN npm install -g pnpm@12.15.0

# Tools agents and the runner need. Chromium comes from Debian so it runs
# on arm64 and x64 alike. ffmpeg converts evidence videos to H.264 MP4.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git gnupg chromium ffmpeg fonts-liberation jq python3 \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*

# The agent CLIs (D2): installed here, logged in by the user, never configured by Corral.
# The agent browser (D4) agents capture evidence with drives the Debian Chromium
# above instead of downloading its own. Pinned, because this layer is cached
# forever otherwise and each machine keeps whatever it first built; to update,
# change a version here.
ARG CLAUDE_CODE_VERSION=2.1.316
ARG CODEX_VERSION=0.166.0
ARG AGENT_BROWSER_VERSION=0.41.0
RUN npm install -g @anthropic-ai/claude-code@$CLAUDE_CODE_VERSION @openai/codex@$CODEX_VERSION agent-browser@$AGENT_BROWSER_VERSION \
  && npm cache clean --force
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
# Google's Antigravity CLI (agy) isn't on npm. Its installer always takes the
# latest release, so the release tarball is pinned here by build and checksum,
# from https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_<arch>.json
ARG ANTIGRAVITY_RELEASE=1.5.30-6546581994995712
ARG ANTIGRAVITY_SHA512_AMD64=de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868
ARG ANTIGRAVITY_SHA512_ARM64=9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83
RUN set -eu; \
  case "$(dpkg --print-architecture)" in \
    amd64) path=linux-x64/cli_linux_x64.tar.gz; sha=$ANTIGRAVITY_SHA512_AMD64 ;; \
    arm64) path=linux-arm/cli_linux_arm64.tar.gz; sha=$ANTIGRAVITY_SHA512_ARM64 ;; \
    *) echo "No Antigravity CLI build for $(dpkg --print-architecture)" >&2; exit 1 ;; \
  esac; \
  curl -fsSL -o /tmp/agy.tar.gz "https://storage.googleapis.com/antigravity-public/antigravity-cli/$ANTIGRAVITY_RELEASE/$path"; \
  echo "$sha  /tmp/agy.tar.gz" | sha512sum -c -; \
  tar -xzf /tmp/agy.tar.gz -C /tmp antigravity; \
  install -m 0755 /tmp/antigravity /usr/local/bin/agy; \
  rm -f /tmp/agy.tar.gz /tmp/antigravity

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches patches
COPY packages/shared/tsconfig/package.json packages/shared/tsconfig/
COPY packages/backend/app-tools/package.json packages/backend/app-tools/
COPY packages/backend/stable/package.json packages/backend/stable/
COPY packages/shared/contracts/package.json packages/shared/contracts/
COPY packages/shared/core/package.json packages/shared/core/
COPY packages/shared/stable-protocol/package.json packages/shared/stable-protocol/
COPY apps/runner/package.json apps/runner/
# The store is a BuildKit cache: a lockfile change downloads only what changed
RUN --mount=type=cache,id=corral-pnpm,target=/pnpm/store,sharing=locked \
  pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @corral/runner...

COPY packages/backend/app-tools packages/backend/app-tools
COPY packages/backend/stable packages/backend/stable
COPY packages/shared/contracts packages/shared/contracts
COPY packages/shared/core packages/shared/core
COPY packages/shared/stable-protocol packages/shared/stable-protocol
# Includes apps/runner/skills, which the runner copies into the claude,
# codex and agy skill directories at startup (they're on volumes, so it can't be baked in)
COPY apps/runner apps/runner

ENV NODE_ENV=production
ENV CORRAL_RUNNER_DATA_DIR=/data/runner
ENV CORRAL_RUNNER_NAME=home-server
ENV CORRAL_CLAUDE_BIN=claude
# Headless browsers started by agents find Chromium here
ENV CHROME_BIN=/usr/bin/chromium
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_DOWNLOAD=1
# claude, codex, agy (~/.gemini) and gh keep their logins under HOME; those directories are volumes.
# They must exist owned by runner here, or Docker creates the mount points
# as root and the logins can't be saved.
ENV HOME=/home/runner
RUN useradd --create-home --uid 1001 runner \
  && mkdir -p /data/runner /home/runner/.claude /home/runner/.codex /home/runner/.gemini /home/runner/.config/gh \
  && chown -R runner:runner /data/runner /home/runner
VOLUME ["/data/runner", "/home/runner/.claude", "/home/runner/.codex", "/home/runner/.gemini", "/home/runner/.config/gh"]
# Last, so a new SHA changes no layer that needs rebuilding
ARG CORRAL_BUILD_SHA=development
ENV CORRAL_BUILD_SHA=$CORRAL_BUILD_SHA
USER runner
WORKDIR /app/apps/runner
CMD ["node", "src/main.ts"]
