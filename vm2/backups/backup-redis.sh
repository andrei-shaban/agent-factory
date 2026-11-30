#!/usr/bin/env bash
# ==============================================================================
# backup-redis.sh — RDB-снапшот Redis фабрики (ВМ №2) → SeaweedFS S3
# Production Blueprint v5.2.1 — G2
# ==============================================================================
set -euo pipefail

LOG_FILE="/var/log/factory-backup.log"
REDIS_HOST="${REDIS_HOST:-redis-factory}"
REDIS_PORT="${REDIS_PORT:-6379}"
REDIS_CA="${REDIS_CA_CERT:-/etc/redis/tls/ca.crt}"

S3_ENDPOINT="${S3_ENDPOINT:-${POSTGRES_BACKUP_S3_ENDPOINT:-${SEAWEED_S3_ENDPOINT:-https://seaweedfs-s3:8333}}}"
S3_BUCKET="${S3_BUCKET:-${SEAWEED_S3_BUCKET_BACKUPS:-postgres-backups}}"

log() { echo "[$(date '+%F %T')] $*" | tee -a "$LOG_FILE"; }

rcli() {
    redis-cli --tls --cacert "$REDIS_CA" --no-auth-warning \
        -a "${REDIS_FACTORY_PASSWORD:?REDIS_FACTORY_PASSWORD not set}" \
        -h "$REDIS_HOST" -p "$REDIS_PORT" "$@"
}

TS=$(date +%Y%m%d_%H%M%S)
KEY="redis/full/${TS}.rdb"
LOCAL="/tmp/dump_${TS}.rdb"

log "=== Redis BGSAVE → ${S3_BUCKET}/${KEY} ==="
rcli BGSAVE

# Ждём смены LASTSAVE (максимум 120 c)
START=$(rcli LASTSAVE)
for _ in $(seq 1 60); do
    sleep 2
    CUR=$(rcli LASTSAVE)
    [[ "$CUR" != "$START" ]] && break
done
sleep 2   # гарантируем flush на диск

cp /redis-data/dump.rdb "$LOCAL"
aws --endpoint-url "$S3_ENDPOINT" s3 cp "$LOCAL" "s3://${S3_BUCKET}/${KEY}"
rm -f "$LOCAL"

log "=== Redis backup завершён ==="