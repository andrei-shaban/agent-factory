#!/usr/bin/env bash
# ==============================================================================
# backup-seaweedfs.sh — tar-архивы томов SeaweedFS (ВМ №2) → SeaweedFS S3
# Production Blueprint v5.2.1 — G3
# ==============================================================================
# ВНИМАНИЕ: hot backup. Для consistent-snapshot перед архивацией остановите
# запись (docker compose stop seaweedfs-filer) — для стенда не требуется.
# ==============================================================================
set -euo pipefail

LOG_FILE="/var/log/factory-backup.log"
S3_ENDPOINT="${S3_ENDPOINT:-${POSTGRES_BACKUP_S3_ENDPOINT:-${SEAWEED_S3_ENDPOINT:-https://seaweedfs-s3:8333}}}"
S3_BUCKET="${S3_BUCKET:-${SEAWEED_S3_BUCKET_BACKUPS:-postgres-backups}}"

log() { echo "[$(date '+%F %T')] $*" | tee -a "$LOG_FILE"; }

backup_volume() {
    local name="$1" path="$2"
    [[ -d "$path" ]] || { log "WARN: том не найден: $path"; return 0; }
    local ts key archive
    ts=$(date +%Y%m%d_%H%M%S)
    key="seaweedfs/${name}/${ts}.tar.gz"
    archive="/tmp/${name}_${ts}.tar.gz"

    log "Архивация ${name} → ${S3_BUCKET}/${key}"
    tar -czf "$archive" -C "$path" .
    aws --endpoint-url "$S3_ENDPOINT" s3 cp "$archive" "s3://${S3_BUCKET}/${key}"
    rm -f "$archive"
    log "OK: ${key}"
}

log "=== SeaweedFS backup ==="
backup_volume "filer-metadata" "/seaweedfs-filer-data"
backup_volume "volume-data"    "/seaweedfs-volume-data"
backup_volume "master-data"    "/seaweedfs-master-data"
log "=== SeaweedFS backup завершён ==="