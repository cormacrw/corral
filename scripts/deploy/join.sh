#!/usr/bin/env bash
# Adds this machine to the Stable network as a runner (D34). Stable's "Add
# machine" prints the command, with a one-time join token:
#
#   scripts/deploy/join.sh --url http://home-server.example.ts.net:4200 --token join_… [--name gaming-pc]
#
# It writes deploy/runner/.env, builds and starts the runner container, waits
# for it to connect, then tells you how to sign in to the agent CLIs and gh.
# Needs Docker with Compose, and git. Run it from a checkout of this repository.
# Never put model-provider or GitHub credentials anywhere here (D2).
set -euo pipefail

cd "$(dirname "$0")/../.."
env_file=deploy/runner/.env
compose=(scripts/deploy/compose.sh --env-file "$env_file" -f deploy/runner/docker-compose.yml)

url='' token='' name='' roles='' slots=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) url=$2; shift 2 ;;
    --token) token=$2; shift 2 ;;
    --name) name=$2; shift 2 ;;
    --roles) roles=$2; shift 2 ;;
    --slots) slots=$2; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done
[[ -n "$url" && -n "$token" ]] || { echo 'Both --url and --token are required: copy the command from Stable → Add machine' >&2; exit 2; }
command -v docker >/dev/null || { echo 'Docker is not installed (docs/runner-wsl2.md covers WSL2)' >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo 'Docker Compose is not installed' >&2; exit 1; }

# The runner and the host updater both dial Stable over http(s)
url=${url/#ws:/http:}
url=${url/#wss:/https:}
url=${url%/}

[[ -f "$env_file" ]] || cp deploy/runner/.env.example "$env_file"
chmod 600 "$env_file"

# Replaces KEY=… in the env file, or adds it
set_env() {
  local key=$1 value=$2 tmp
  tmp=$(mktemp "$env_file.XXXXXX")
  awk -v key="$key" -v value="$value" 'BEGIN { done = 0 } $0 ~ "^" key "=" { print key "=" value; done = 1; next } { print } END { if (!done) print key "=" value }' "$env_file" > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$env_file"
}
get_env() {
  sed -n "s/^$1=//p" "$env_file" | tail -n 1
}

set_env CORRAL_STABLE_URL "$url"
set_env CORRAL_JOIN_TOKEN "$token"
set_env CORRAL_RUNNER_NAME "${name:-$(get_env CORRAL_RUNNER_NAME | grep -v '^gaming-pc$' || true)}"
[[ -n "$(get_env CORRAL_RUNNER_NAME)" ]] || set_env CORRAL_RUNNER_NAME "$(hostname -s)"
[[ -z "$roles" ]] || set_env CORRAL_RUNNER_ROLES "$roles"
[[ -z "$slots" ]] || set_env CORRAL_RUNNER_SLOTS "$slots"
# Agent commits need an author; this machine's git identity, unless set already
[[ -n "$(get_env CORRAL_GIT_AUTHOR_NAME)" ]] || set_env CORRAL_GIT_AUTHOR_NAME "$(git config user.name || true)"
[[ -n "$(get_env CORRAL_GIT_AUTHOR_EMAIL)" ]] || set_env CORRAL_GIT_AUTHOR_EMAIL "$(git config user.email || true)"
if [[ -z "$(get_env CORRAL_GIT_AUTHOR_NAME)" || -z "$(get_env CORRAL_GIT_AUTHOR_EMAIL)" ]]; then
  echo "Set CORRAL_GIT_AUTHOR_NAME and CORRAL_GIT_AUTHOR_EMAIL in $env_file (or git config --global user.name/user.email), then run this again" >&2
  exit 1
fi

platform=$(uname -s)
install_agent=false
if [[ "$platform" == Darwin ]]; then
  if command -v jq >/dev/null && python3 --version >/dev/null 2>&1; then
    set_env CORRAL_RUNNER_AUTO_UPDATE true
    install_agent=true
  else
    echo 'Skipping automatic updates. Install jq and Python 3 (brew install jq python), then follow docs/runner-macos.md.' >&2
  fi
fi

echo "Building and starting the runner as $(get_env CORRAL_RUNNER_NAME)…"
"${compose[@]}" up -d --build

# The join token is used up on the first connect; the machine's own
# credential is in its data volume from then on
echo 'Waiting for it to join Stable…'
for _ in $(seq 1 60); do
  if docker compose --env-file "$env_file" -f deploy/runner/docker-compose.yml logs runner 2>/dev/null | grep -q 'runner connected'; then
    echo "Joined. It shows in Stable → Machines."
    echo
    echo 'Sign in once, inside the container (the logins stay on its volumes; Corral never reads them):'
    echo '  docker exec -it corral-remote-runner claude'
    echo '  docker exec -it corral-remote-runner codex login --device-auth'
    echo '  docker exec -it corral-remote-runner agy login --no-browser'
    echo '  docker exec -it corral-remote-runner gh auth login && docker exec corral-remote-runner gh auth setup-git'
    if [[ "$install_agent" == true ]]; then
      scripts/deploy/install-runner-update.sh
    elif [[ "$platform" == Linux ]]; then
      cat <<'TIMER'

To enable automatic updates on Linux/WSL, see docs/runner-wsl2.md and run:
  sudo apt-get install -y jq python3
  sudo cp scripts/deploy/corral-runner-update.{service,timer} /etc/systemd/system/
  sudo systemctl edit --full corral-runner-update.service
  # Set ExecStart to the absolute path of scripts/deploy/runner-update.sh in this checkout.
  sudo git config --global --add safe.directory "$PWD"
  sudo systemctl daemon-reload
  sudo systemctl enable --now corral-runner-update.timer
  systemctl list-timers corral-runner-update.timer
Then set CORRAL_RUNNER_AUTO_UPDATE=true in deploy/runner/.env and recreate the runner.
TIMER
    fi
    exit 0
  fi
  sleep 2
done
echo 'It has not joined after 2 minutes. Check that this machine can reach the URL, and the logs:' >&2
echo "  docker compose --env-file $env_file -f deploy/runner/docker-compose.yml logs --tail=50 runner" >&2
echo 'A join token works once and for an hour; get a new one from Stable → Add machine if needed.' >&2
exit 1
