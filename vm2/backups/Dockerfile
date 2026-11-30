# ==============================================================================
# vm2/backups/Dockerfile
# Backup container (ВМ №2) — PostgreSQL, Redis, SeaweedFS → S3
# Production Blueprint v5.2.1
# ==============================================================================
# Оптимизация кэширования BuildKit:
#   --mount=type=cache — кэш apk-пакетов между сборками
#   COPY --link — слои независимы от родительских (лучше попадают в кэш)
#   Объединённые RUN — меньше слоёв, меньше инвалидаций
#
# Сборка (из vm2/):
#   docker compose build backup
#
# Или явно с BuildKit:
#   DOCKER_BUILDKIT=1 docker build -f backups/Dockerfile -t factory-vm2-backup:latest backups/
# ==============================================================================
# syntax=docker/dockerfile:1

# ==============================================================================
# БАЗОВЫЙ ОБРАЗ (Alpine 3.21 — стабильный, минимальный)
# ==============================================================================
FROM alpine:3.21 AS runtime

# ------------------------------------------------------------------------------
# Метаданные (OCI labels)
# ------------------------------------------------------------------------------
LABEL org.opencontainers.image.title="factory-backup"
LABEL org.opencontainers.image.description="Automated backup container for PostgreSQL, Redis, SeaweedFS → S3"
LABEL org.opencontainers.image.vendor="Factory Agents Platform"
LABEL org.opencontainers.image.version="1.0.0"

# ------------------------------------------------------------------------------
# Переменные окружения
# ------------------------------------------------------------------------------
ENV TZ=Asia/Yekaterinburg
ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8

# ------------------------------------------------------------------------------
# Системные пакеты (с кэшированием BuildKit)
# ------------------------------------------------------------------------------
# Кэш apk-пакетов сохраняется между сборками (--mount=type=cache).
# sharing=locked — предотвращает гонки при параллельных сборках.
# Пакеты:
#   bash, curl, jq, ca-certificates, tzdata — базовые утилиты
#   postgresql17-client — pg_basebackup, psql
#   redis — redis-cli
#   aws-cli — S3 uploads (Signature v4)
#   tar, gzip — архивация
# ------------------------------------------------------------------------------
RUN --mount=type=cache,target=/var/cache/apk,sharing=locked,id=apk-cache \
    set -eux; \
    apk update; \
    apk add --no-cache \
        bash \
        curl \
        jq \
        ca-certificates \
        tzdata \
        postgresql17-client \
        redis \
        aws-cli \
        tar \
        gzip \
        coreutils \
        findutils \
        grep \
        sed \
        gawk; \
    # Очистка временных файлов (кэш apk сохраняется в mount)
    rm -rf /tmp/* /var/tmp/*; \
    # Проверка установки
    pg_basebackup --version; \
    redis-cli --version; \
    aws --version

# ------------------------------------------------------------------------------
# Создание директорий
# ------------------------------------------------------------------------------
RUN set -eux; \
    mkdir -p /opt/backup /var/log /tmp/backup-staging; \
    chmod 0755 /opt/backup /var/log /tmp/backup-staging

# ------------------------------------------------------------------------------
# Копирование скриптов бэкапа (--link: слой независим от родительского)
# ------------------------------------------------------------------------------
# Изменения в скриптах НЕ инвалидируют кэш установки пакетов.
COPY --link backup.sh /opt/backup/backup.sh
COPY --link backup-redis.sh /opt/backup/backup-redis.sh
COPY --link backup-seaweedfs.sh /opt/backup/backup-seaweedfs.sh

# ------------------------------------------------------------------------------
# Копирование crontab (--link: слой независим от родительского)
# ------------------------------------------------------------------------------
COPY --link crontab /etc/crontabs/root

# ------------------------------------------------------------------------------
# Права доступа
# ------------------------------------------------------------------------------
RUN set -eux; \
    chmod +x /opt/backup/*.sh; \
    chmod 0600 /etc/crontabs/root

# ------------------------------------------------------------------------------
# Проверка конфигурации
# ------------------------------------------------------------------------------
RUN set -eux; \
    # Проверка синтаксиса bash-скриптов
    bash -n /opt/backup/backup.sh; \
    bash -n /opt/backup/backup-redis.sh; \
    bash -n /opt/backup/backup-seaweedfs.sh; \
    # Проверка crontab
    crontab -l

# ------------------------------------------------------------------------------
# Рабочая директория
# ------------------------------------------------------------------------------
WORKDIR /opt/backup

# ------------------------------------------------------------------------------
# Точка входа: cron в foreground режиме
# ------------------------------------------------------------------------------
# -f — foreground (не daemonize)
# -l 8 — log level 8 (info)
# -L /dev/stdout — логи в stdout (для docker logs)
CMD ["crond", "-f", "-l", "8", "-L", "/dev/stdout"]

# ------------------------------------------------------------------------------
# Healthcheck (проверка работы cron)
# ------------------------------------------------------------------------------
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD pgrep -x crond || exit 1