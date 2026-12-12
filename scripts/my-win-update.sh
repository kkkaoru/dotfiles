#!/bin/bash
# Keep this Windows machine's dotfiles checkout, Pi install and ~/.pi config current, on the
# machine itself: the DotfilesUpdate scheduled task runs this daily and again five minutes after
# logon, so my-win cannot drift far behind the repository the way it did before.
#   (Git Bash on my-win)  ~/ghq/github.com/kkkaoru/dotfiles/scripts/my-win-update.sh
#   --status          report versions and drift, change nothing
#   --install-task    register/refresh the DotfilesUpdate scheduled task
#   (from the Mac)    ssh my-win '~/ghq/github.com/kkkaoru/dotfiles/scripts/my-win-update.sh'
set -uo pipefail

DOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PI_PACKAGE="@earendil-works/pi-coding-agent"
TASK="DotfilesUpdate"
STATE="${HOME}/.local/state"
LOG="${STATE}/my-win-update.log"
# The tracked half of .pi/agent. Everything else there (auth, sessions, models-store, npm) is
# machine state that a copy must not touch.
PI_FILES="settings.json models.json mcp.json AGENTS.md ollama-cloud.json"

mkdir -p "${STATE}"
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "${LOG}"; }

# Git Bash rewrites a /flag argument into a Windows path; schtasks needs them verbatim.
task() { MSYS2_ARG_CONV_EXCL='*' schtasks "$@"; }

pi_version() { pi --version 2>/dev/null | tail -n 1; }

pull_dotfiles() {
  git -C "${DOT}" config core.longpaths true
  # A dirty checkout means someone edited it on purpose; never fight that, just report it.
  if [ -n "$(git -C "${DOT}" status --porcelain 2>/dev/null)" ]; then
    log "dotfiles: local changes, not pulling ($(git -C "${DOT}" rev-parse --short HEAD))"
    return 0
  fi
  if git -C "${DOT}" pull --ff-only --quiet origin master 2>>"${LOG}"; then
    log "dotfiles: $(git -C "${DOT}" rev-parse --short HEAD)"
  else
    log "dotfiles: pull failed (offline?), staying at $(git -C "${DOT}" rev-parse --short HEAD)"
  fi
}

sync_pi_config() {
  local src="${DOT}/.pi" dst="${HOME}/.pi" name
  [ -d "${src}/agent" ] || return 0
  mkdir -p "${dst}/agent"
  for name in ${PI_FILES}; do
    [ -f "${src}/agent/${name}" ] || continue
    cmp -s "${src}/agent/${name}" "${dst}/agent/${name}" && continue
    cp -f "${src}/agent/${name}" "${dst}/agent/${name}" && log "pi config: ${name} updated"
  done
  if [ -d "${src}/agent/themes" ]; then
    mkdir -p "${dst}/agent/themes"
    cp -f "${src}"/agent/themes/* "${dst}/agent/themes/" 2>/dev/null
  fi
  [ -f "${src}/web-search.json" ] && cp -f "${src}/web-search.json" "${dst}/web-search.json"
  # Extension and package links already point into the checkout, so a pull updates them in
  # place. shortcut: a brand-new extension directory is not linked here; create-symlinks.sh
  # owns that list, run it on my-win when one is added.
  return 0
}

upgrade_git() {
  command -v winget >/dev/null 2>&1 || return 0
  # winget prints a header row and then one row per pending upgrade; Git.Git only when outdated.
  winget upgrade --include-unknown 2>/dev/null | grep -q '^Git[[:space:]]' || {
    log "git: $(git --version) current"
    return 0
  }
  log "git: upgrading Git for Windows"
  if winget upgrade --id Git.Git --silent --disable-interactivity \
    --accept-source-agreements --accept-package-agreements >>"${LOG}" 2>&1; then
    log "git: upgraded, restart the shell to use it"
  else
    log "git: winget upgrade failed, see ${LOG}"
  fi
}

upgrade_pi() {
  if ! command -v bun >/dev/null 2>&1; then
    log "pi: bun missing, skipped"
    return 0
  fi
  local have want
  have="$(pi_version)"
  want="$(bun pm view "${PI_PACKAGE}" version 2>/dev/null | tail -n 1)"
  if [ -z "${want}" ]; then
    log "pi: cannot read the latest version, skipped"
    return 0
  fi
  if [ "${have}" = "${want}" ]; then
    log "pi: ${have} current"
    return 0
  fi
  log "pi: ${have} -> ${want}"
  if bun add -g "${PI_PACKAGE}@latest" >>"${LOG}" 2>&1; then
    log "pi: now $(pi_version)"
  else
    # A running pi.exe holds the binary; the next run picks the upgrade up.
    log "pi: upgrade failed, see ${LOG}"
    return 1
  fi
}

status() {
  echo "dotfiles: $(git -C "${DOT}" rev-parse --short HEAD 2>/dev/null) ($(git -C "${DOT}" status -sb 2>/dev/null | head -n 1))"
  echo "pi:       $(pi_version)"
  echo "bun:      $(bun --version 2>/dev/null)"
  echo "git:      $(git --version 2>/dev/null)"
  echo "task:     $(task /query /tn "${TASK}" >/dev/null 2>&1 && echo registered || echo missing)"
}

install_task() {
  local bash_exe script ps1
  bash_exe="$(cygpath -w "${BASH:-/usr/bin/bash}")"
  script="$(cygpath -m "${DOT}/scripts/my-win-update.sh")"
  ps1="$(mktemp "${TMPDIR:-/tmp}/dotfiles-task.XXXXXX.ps1")" || { log "task: cannot create a temp script"; return 1; }
  cat >"${ps1}" <<PS
\$action = New-ScheduledTaskAction -Execute '${bash_exe}' -Argument '-l "${script}"'
\$daily  = New-ScheduledTaskTrigger -Daily -At 09:00
\$logon  = New-ScheduledTaskTrigger -AtLogOn
\$logon.Delay = 'PT5M'
\$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable \`
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) \`
  -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
Register-ScheduledTask -TaskName '${TASK}' -Action \$action -Trigger \$daily, \$logon \`
  -Settings \$settings -Description 'Keep dotfiles, Pi and ~/.pi current (scripts/my-win-update.sh)' -Force | Out-Null
PS
  if powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "${ps1}")" >>"${LOG}" 2>&1 \
    && task /query /tn "${TASK}" >/dev/null 2>&1; then
    log "task: ${TASK} runs daily 09:00 and 5 min after logon"
  else
    log "task: registration failed, see ${LOG}"
    rm -f "${ps1}"
    return 1
  fi
  rm -f "${ps1}"
}

case "${1:-}" in
  --status) status ;;
  --install-task) install_task ;;
  "" )
    log "--- my-win update"
    pull_dotfiles
    sync_pi_config
    upgrade_pi
    upgrade_git
    status
    ;;
  *) echo "usage: $(basename "$0") [--status|--install-task]" >&2; exit 2 ;;
esac
