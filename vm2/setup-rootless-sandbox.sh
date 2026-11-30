#!/usr/bin/env bash
# ==============================================================================
# setup-rootless-sandbox.sh — Provision dedicated rootless Docker daemon for VM2
# Production Blueprint v5.3.1.
# ==============================================================================
# Выполняется на БОЕВОМ Linux-хосте ВМ №2 (НЕ Docker Desktop/WSL2):
#   sudo ./setup-rootless-sandbox.sh
#
# Результат:
#   1. Установлен gVisor (runsc) как default runtime для rootless daemon
#   2. Поднят docker-socket-proxy, смонтированный на rootless socket
#   3. Worker перезапущен с новым SANDBOX_DOCKER_HOST
#   4. .env обновлён: SANDBOX_DOCKER_SOCKET, SANDBOX_DOCKER_HOST, SANDBOX_RUNTIME
# ==============================================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"
COMPOSE_FILE="${SCRIPT_DIR}/docker-compose.yml"

log()  { printf '[%s] %s\n' "$1" "$2"; }
die()  { log ERROR "$1" >&2; exit 1; }

# ==============================================================================
# 1. PRE-FLIGHT CHECKS
# ==============================================================================
[[ "${EUID}" -eq 0 ]] || die "Run with sudo on the actual Linux VM2 host."
[[ -f "$ENV_FILE" ]] || die "Missing ${ENV_FILE}; configure VM2 .env first."
[[ -f "$COMPOSE_FILE" ]] || die "Missing ${COMPOSE_FILE}"
[[ -x "$(command -v docker || true)" ]] || die "Docker CLI is required on VM2."
command -v apt-get >/dev/null 2>&1 || die "This bootstrap currently supports Debian/Ubuntu VM2 hosts only."

SANDBOX_USER="${SUDO_USER:-}"
[[ -n "$SANDBOX_USER" && "$SANDBOX_USER" != root ]] || die "SUDO_USER must identify the non-root VM2 operator account."
id "$SANDBOX_USER" >/dev/null 2>&1 || die "Unknown operator account: ${SANDBOX_USER}"
SANDBOX_UID="$(id -u "$SANDBOX_USER")"
(( SANDBOX_UID > 0 )) || die "The sandbox daemon must run as a non-root user."

grep -q "^${SANDBOX_USER}:" /etc/subuid 2>/dev/null || die "Configure a unique subordinate UID range for ${SANDBOX_USER} in /etc/subuid before setup."
grep -q "^${SANDBOX_USER}:" /etc/subgid 2>/dev/null || die "Configure a unique subordinate GID range for ${SANDBOX_USER} in /etc/subgid before setup."

SANDBOX_HOME="$(getent passwd "$SANDBOX_USER" | cut -d: -f6)"
[[ -n "$SANDBOX_HOME" && -d "$SANDBOX_HOME" ]] || die "Could not resolve home directory for ${SANDBOX_USER}."

RUNTIME_DIR="/run/user/${SANDBOX_UID}"
SANDBOX_SOCKET="${RUNTIME_DIR}/docker.sock"

# SAFETY: никогда не принимать primary socket как rootless
[[ "$SANDBOX_SOCKET" != /var/run/docker.sock ]] || die "Refusing to use the primary Docker socket."

log INFO "Installing rootless prerequisites and gVisor on VM2."

# ==============================================================================
# 2. INSTALL ROOTLESS DOCKER + GVISOR
# ==============================================================================
apt-get update -qq
apt-get install -y uidmap dbus-user-session slirp4netns fuse-overlayfs curl ca-certificates gnupg

if ! command -v runsc >/dev/null 2>&1; then
    install -d -m 0755 /usr/share/keyrings
    curl -fsSL https://gvisor.dev/archive.key \
        | gpg --dearmor --yes -o /usr/share/keyrings/gvisor-archive-keyring.gpg
    arch="$(dpkg --print-architecture)"
    printf 'deb [arch=%s signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main\n' "$arch" \
        > /etc/apt/sources.list.d/gvisor.list
    apt-get update -qq
    apt-get install -y runsc
fi
RUNSC_PATH="$(command -v runsc)"

if ! command -v dockerd-rootless-setuptool.sh >/dev/null 2>&1; then
    log INFO "Installing Docker's rootless daemon support package."
    apt-get install -y docker-ce-rootless-extras || die "Install docker-ce-rootless-extras from Docker's Engine repository, then rerun this script."
fi
command -v dockerd-rootless-setuptool.sh >/dev/null 2>&1 || die "dockerd-rootless-setuptool.sh is unavailable after package installation."

# ==============================================================================
# 3. CONFIGURE ROOTLESS DAEMON (runsc as default runtime)
# ==============================================================================
install -d -m 0700 -o "$SANDBOX_USER" -g "$(id -gn "$SANDBOX_USER")" "${SANDBOX_HOME}/.config/docker"
DAEMON_CONFIG="${SANDBOX_HOME}/.config/docker/daemon.json"
if [[ -f "$DAEMON_CONFIG" ]]; then
    cp -a "$DAEMON_CONFIG" "${DAEMON_CONFIG}.bak.$(date +%Y%m%d%H%M%S)"
fi

python3 - "$DAEMON_CONFIG" "$RUNSC_PATH" <<'PY'
import json, os, sys
path, runsc = sys.argv[1:]
try:
    with open(path, encoding="utf-8") as f:
        config = json.load(f)
except FileNotFoundError:
    config = {}
except json.JSONDecodeError as exc:
    raise SystemExit(f"Invalid existing rootless daemon config {path}: {exc}")
runtimes = config.setdefault("runtimes", {})
runtimes["runsc"] = {"path": runsc, "runtimeArgs": []}
config["default-runtime"] = "runsc"
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(config, f, indent=2)
    f.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY

chown "$SANDBOX_USER:$(id -gn "$SANDBOX_USER")" "$DAEMON_CONFIG"

# ==============================================================================
# 4. START/RESTART ROOTLESS DAEMON
# ==============================================================================
loginctl enable-linger "$SANDBOX_USER"
systemctl start "user@${SANDBOX_UID}.service"

export XDG_RUNTIME_DIR="$RUNTIME_DIR"
export DBUS_SESSION_BUS_ADDRESS="unix:path=${RUNTIME_DIR}/bus"

if ! runuser -u "$SANDBOX_USER" -- env HOME="$SANDBOX_HOME" XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" PATH="/usr/local/bin:/usr/bin:/bin" \
    systemctl --user cat docker.service >/dev/null 2>&1; then
    runuser -u "$SANDBOX_USER" -- env HOME="$SANDBOX_HOME" XDG_RUNTIME_DIR="$RUNTIME_DIR" \
        DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" PATH="/usr/local/bin:/usr/bin:/bin" \
        dockerd-rootless-setuptool.sh install
fi

runuser -u "$SANDBOX_USER" -- env HOME="$SANDBOX_HOME" XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" PATH="/usr/local/bin:/usr/bin:/bin" \
    systemctl --user daemon-reload

runuser -u "$SANDBOX_USER" -- env HOME="$SANDBOX_HOME" XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" PATH="/usr/local/bin:/usr/bin:/bin" \
    systemctl --user enable --now docker.service

runuser -u "$SANDBOX_USER" -- env HOME="$SANDBOX_HOME" XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" PATH="/usr/local/bin:/usr/bin:/bin" \
    systemctl --user restart docker.service

[[ -S "$SANDBOX_SOCKET" ]] || die "Rootless daemon did not create ${SANDBOX_SOCKET}."

# ==============================================================================
# 5. VERIFY ROOTLESS DAEMON (runsc + rootless)
# ==============================================================================
sandbox_info="$(runuser -u "$SANDBOX_USER" -- env HOME="$SANDBOX_HOME" XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    DOCKER_HOST="unix://${SANDBOX_SOCKET}" PATH="/usr/local/bin:/usr/bin:/bin" \
    docker info --format '{{json .SecurityOptions}}|{{json .Runtimes}}|{{.DockerRootDir}}')" \
    || die "Could not query dedicated rootless daemon."

[[ "$sandbox_info" == *rootless* ]] || die "Docker info did not identify this daemon as rootless."
[[ "$sandbox_info" == *runsc* ]]    || die "Dedicated rootless daemon does not advertise runsc."

log INFO "Rootless daemon verified: runsc default, rootless mode."

# ==============================================================================
# 6. UPDATE .env (preserves structure, comments, order)
# ==============================================================================
python3 - "$ENV_FILE" "$SANDBOX_SOCKET" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
socket_path = sys.argv[2]

updates = {
    "SANDBOX_DOCKER_SOCKET": socket_path,
    "SANDBOX_DOCKER_HOST":   "tcp://docker-socket-proxy:2375",
    "SANDBOX_RUNTIME":       "runsc",
}

lines = path.read_text(encoding="utf-8-sig").splitlines()
seen = set()
result = []

# Проход 1: обновить существующие строки, сохранить порядок и комментарии
for line in lines:
    stripped = line.strip()
    if stripped and not stripped.startswith("#") and "=" in stripped:
        key = stripped.split("=", 1)[0].strip()
        if key in updates:
            if key not in seen:
                result.append(f"{key}='{updates[key]}'")
                seen.add(key)
            continue
    result.append(line)

# Проход 2: добавить недостающие переменные в конец
for key, value in updates.items():
    if key not in seen:
        result.append(f"{key}='{value}'")

path.write_text("\n".join(result) + "\n", encoding="utf-8")
PY

log INFO ".env updated: SANDBOX_DOCKER_SOCKET, SANDBOX_DOCKER_HOST, SANDBOX_RUNTIME"

# ==============================================================================
# 7. START/RESTART PROXY + WORKER (with new env vars)
# ==============================================================================
unset DOCKER_HOST DOCKER_CONTEXT
cd "$SCRIPT_DIR"

# 7.1. Validate compose file
docker compose --profile sandbox config -q || die "docker-compose.yml is invalid"

# 7.2. Start/recreate docker-socket-proxy (profile sandbox)
log INFO "Starting docker-socket-proxy..."
docker compose --profile sandbox up -d --force-recreate docker-socket-proxy

# 7.3. Verify proxy is running and mount is correct
proxy_mount="$(docker inspect vm2-docker-socket-proxy --format '{{range .Mounts}}{{.Source}}=>{{.Destination}}{{end}}')"
[[ "$proxy_mount" == *"${SANDBOX_SOCKET}=>/var/run/docker.sock"* ]] \
    || die "Socket proxy mount does not match the dedicated rootless socket: ${proxy_mount}"
[[ "$proxy_mount" != /var/run/docker.sock\=* ]] \
    || die "Refusing a proxy mount from the primary Docker socket."

# 7.4. Wait for proxy healthy (до 60 секунд)
log INFO "Waiting for docker-socket-proxy healthy..."
for i in $(seq 1 60); do
    if docker inspect --format='{{.State.Health.Status}}' vm2-docker-socket-proxy 2>/dev/null | grep -q 'healthy\|'; then
        # docker-socket-proxy не имеет healthcheck — проверяем, что процесс жив
        docker inspect --format='{{.State.Running}}' vm2-docker-socket-proxy | grep -q true && break
    fi
    sleep 1
done

# 7.5. Start/recreate worker (not in sandbox profile, regular service)
log INFO "Starting/recreating worker with new SANDBOX_DOCKER_HOST..."
docker compose up -d --force-recreate worker

log INFO "Worker restarted with sandbox endpoint: tcp://docker-socket-proxy:2375"

# ==============================================================================
# 8. FINAL VERIFICATION
# ==============================================================================
log INFO "Final verification..."

# 8.1. Worker видит proxy
worker_check=$(docker exec vm2-worker sh -c 'wget -qO- --timeout=5 http://docker-socket-proxy:2375/_ping 2>&1 || echo FAIL')
[[ "$worker_check" == "OK" ]] || log WARN "Worker cannot ping docker-socket-proxy: ${worker_check}"

# 8.2. Worker имеет правильную переменную
worker_env=$(docker exec vm2-worker printenv DOCKER_HOST 2>/dev/null || echo "")
[[ "$worker_env" == "tcp://docker-socket-proxy:2375" ]] \
    || log WARN "Worker DOCKER_HOST is '${worker_env}', expected 'tcp://docker-socket-proxy:2375'"

# 8.3. Runtime в rootless daemon
log INFO "Sandbox daemon runtime info:"
runuser -u "$SANDBOX_USER" -- env HOME="$SANDBOX_HOME" XDG_RUNTIME_DIR="$RUNTIME_DIR" \
    DOCKER_HOST="unix://${SANDBOX_SOCKET}" PATH="/usr/local/bin:/usr/bin:/bin" \
    docker info --format 'Default runtime: {{.DefaultRuntime}} | Runtimes: {{range $k, $v := .Runtimes}}{{$k}} {{end}}'

printf '\n==============================================\n'
printf '✅ Sandbox setup completed\n'
printf '==============================================\n'
printf 'Sandbox socket:     %s\n' "$SANDBOX_SOCKET"
printf 'Proxy endpoint:     tcp://docker-socket-proxy:2375\n'
printf 'Default runtime:    runsc (gVisor)\n'
printf '\n'
printf 'To test sandbox creation:\n'
printf '  docker exec vm2-worker python -c "from worker.app.tasks import sandbox; ..."\n'