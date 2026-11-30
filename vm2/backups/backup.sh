#!/usr/bin/env bash
# ==============================================================================
# backup.sh — Full backup PostgreSQL Runtime (ВМ №2) → SeaweedFS S3
# Production Blueprint v5.2.1 — G1
# ==============================================================================
# pg_basebackup под replication-пользователем backup_user (права REPLICATION +
# правило pg_hba создаются init-скриптом 01-create-databases.sql.sh).
# Загрузка в S3 через aws-cli (SigV4); curl с legacy-заголовком не работает.
# ==============================================================================
set -euo pipefail

LOG_FILE="/var/log/factory-backup.log"
RETENTION_DAYS=30

PG_HOST="${PG_HOST:-postgres-runtime}"
PG_PORT="${PG_PORT:-5432}"
PG_USER="${PG_BACKUP_USER:-backup_user}"
export PGPASSWORD="${PG_BACKUP_PASSWORD:-${POSTGRES_RUNTIME_PASSWORD:?POSTGRES_RUNTIME_PASSWORD not set}}"

S3_ENDPOINT="${S3_ENDPOINT:-${POSTGRES_BACKUP_S3_ENDPOINT:-${SEAWEED_S3_ENDPOINT:-https://seaweedfs-s3:8333}}}"
S3_BUCKET="${S3_BUCKET:-${SEAWEED_S3_BUCKET_BACKUPS:-postgres-backups}}"

log() { echo "[$(date '+%F %T')] $*" | tee -a "$LOG_FILE"; }

TS=$(date +%Y%m%d_%H%M%S)
DIR="/tmp/pg_backup_${TS}"
ARCHIVE="/tmp/pg_backup_${TS}.tar.gz"
KEY="postgres/full/${TS}.tar.gz"

log "=== PostgreSQL full backup → ${S3_BUCKET}/${KEY} ==="
mkdir -p "$DIR"

pg_basebackup -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" \
    -D "$DIR" -Ft -z -P --checkpoint=fast --wal-method=stream 2>&1 | tee -a "$LOG_FILE"

tar -czf "$ARCHIVE" -C /tmp "$(basename "$DIR")"
rm -rf "$DIR"

aws --endpoint-url "$S3_ENDPOINT" s3 cp "$ARCHIVE" "s3://${S3_BUCKET}/${KEY}"
rm -f "$ARCHIVE"
log "OK: загружено ${KEY}"

# Ротация WAL-архива (том смонтирован в /wal-archive)
if [[ -d /wal-archive ]]; then
    N=$(find /wal-archive -type f -mtime +${RETENTION_DAYS} -delete -print | wc -l)
    log "WAL cleanup: удалено ${N} файлов старше ${RETENTION_DAYS} дн."
fi

log "=== PostgreSQL backup завершён ==="