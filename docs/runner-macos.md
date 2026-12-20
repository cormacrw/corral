# Automatic runner updates on macOS

Use a dedicated checkout on the Mac, outside the runner's mounted volumes.
The updater checks out detached commits and refuses tracked edits. As the
logged-in user, make sure Docker Desktop with Compose is running, Tailscale
can reach Stable, and `git fetch origin main` works without a prompt. Install
`jq` and Python 3 if needed (`brew install jq python`). The system Bash works.

For a new machine run the command from **Stable → Add machine**. With those
tools installed, it enables automatic draining before building and loads a
per-user LaunchAgent after joining. No sudo is needed. If the tools were
missing, the join still works. Follow the steps below after installing them.

## Enable updates on an already-joined Mac

Pause the projects this machine serves and wait for its runs to finish.
From the clean runner checkout, get the release that includes the updater
(replace `SERVER_COMMIT` with the full server commit shown in Stable).

```sh
git fetch origin main
git checkout --detach SERVER_COMMIT
```

Set `CORRAL_RUNNER_AUTO_UPDATE=true` in `deploy/runner/.env`. Rebuild once
to apply the setting and include Python for volume access, then install the job.

```sh
scripts/deploy/compose.sh --env-file deploy/runner/.env -f deploy/runner/docker-compose.yml up -d --build runner
scripts/deploy/install-runner-update.sh
launchctl print "gui/$(id -u)/com.corral.runner-update"
```

The existing volume keeps the machine credential and CLI logins. No new join
token is needed. Never run `down -v`. Resume the projects once the runner
is online in **Stable → Machines**. Rerun the installer if the checkout moves.

## Check or remove the job

The job runs at login and every minute while logged in and awake. A sleeping
or logged-out Mac cannot update. If Docker Desktop is stopped, the job retries
on its next tick. It builds while runs finish and replaces only the idle runner.
Check the log for both output and errors with
`tail -f ~/Library/Logs/corral-runner-update.log`. After fixing a failed
update, retry from **Stable → Machines**.

To remove the job, wait for any update to finish, then run

```sh
launchctl bootout "gui/$(id -u)/com.corral.runner-update"
rm "$HOME/Library/LaunchAgents/com.corral.runner-update.plist"
```

Set `CORRAL_RUNNER_AUTO_UPDATE=false` in the same env file and repeat the
Compose command above when idle so the runner stops automatically draining
for ordinary version changes. Incompatible agent tools still require a rebuild.
