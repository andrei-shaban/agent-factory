# scripts/pack_airgap.py
"""
Упаковка проекта для переноса в Air-Gap контур.

Создаёт два архива:
  - исходники проекта (кроме исключений)
  - локальные Docker-образы

Исключения: .venv, dist, .cache (и всё, что в них), а также файлы *.bak.

Запуск:
    python scripts/pack_airgap.py
    python scripts/pack_airgap.py --project D:\\agent-factory --output E:\\bundle
"""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tarfile
from datetime import datetime, timezone
from pathlib import Path

# Папки-исключения — всё, что в них содержится, пропускается
EXCLUDE_DIRS = {".venv", "dist", ".cache"}
# Суффиксы файлов, которые пропускаются
EXCLUDE_SUFFIXES = {".bak"}


def log(msg: str) -> None:
    print(msg, flush=True)


def should_skip(path: Path) -> bool:
    """Проверяет, находится ли путь внутри исключённой директории."""
    return any(part in EXCLUDE_DIRS for part in path.parts)


def sha256_file(path: Path) -> str:
    """Считает SHA-256 файла."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def human_size(size: int) -> str:
    """Форматирует размер файла в читаемый вид."""
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024:
            return f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TB"


def archive_sources(project_root: Path, output_dir: Path) -> Path:
    """Архивирует исходники проекта, исключая указанные директории и файлы."""
    date = datetime.now(timezone.utc).strftime("%Y%m%d")
    archive_name = f"project-src-{date}.tar.gz"
    archive_path = output_dir / archive_name

    arc_root = project_root.name
    count = 0

    with tarfile.open(archive_path, "w:gz") as tar:
        for root, dirs, files in os.walk(project_root):
            root_path = Path(root)

            # Фильтруем директории на месте — os.walk не будет в них спускаться
            dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS]

            for file in files:
                file_path = root_path / file

                # Дополнительная проверка на случай, если файл внутри исключённой папки
                if should_skip(file_path):
                    continue

                # Пропускаем .pyc, .pyo и .bak
                if file_path.suffix.lower() in EXCLUDE_SUFFIXES | {".pyc", ".pyo"}:
                    continue

                arcname = str(Path(arc_root) / file_path.relative_to(project_root))
                # На Windows нормализуем разделители для tar
                arcname = arcname.replace(os.sep, "/")

                tar.add(file_path, arcname=arcname)
                count += 1

    log(f"  Файлов в архиве: {count}")
    return archive_path


def collect_local_images() -> list[str]:
    """Получает список всех локальных Docker-образов."""
    try:
        result = subprocess.run(
            ["docker", "images", "--format", "{{.Repository}}:{{.Tag}}"],
            capture_output=True,
            text=True,
            check=True,
        )
        images = [line.strip() for line in result.stdout.splitlines() if line.strip()]
        # Фильтруем <none> теги
        return [img for img in images if "<none>" not in img]
    except subprocess.CalledProcessError as e:
        log(f"  ⚠ Не удалось получить список образов: {e}")
        return []


def archive_images(images: list[str], output_dir: Path) -> Path | None:
    """Сохраняет Docker-образы в tar-архив."""
    if not images:
        log("  ⚠ Нет образов для сохранения")
        return None

    date = datetime.now(timezone.utc).strftime("%Y%m%d")
    archive_name = f"docker-images-{date}.tar"
    archive_path = output_dir / archive_name

    cmd = ["docker", "save", "-o", str(archive_path), *images]
    log(f"  Сохраняем {len(images)} образов...")

    try:
        subprocess.run(cmd, check=True)
        return archive_path
    except subprocess.CalledProcessError as e:
        log(f"  ✗ Ошибка при сохранении образов: {e}")
        return None


def write_checksums(archives: list[Path], output_dir: Path) -> Path:
    """Создаёт файл с SHA-256 контрольными суммами архивов."""
    path = output_dir / "checksums.sha256"
    with path.open("w", encoding="utf-8") as f:
        for archive in archives:
            digest = sha256_file(archive)
            f.write(f"{digest}  {archive.name}\n")
    return path


def main() -> int:
    parser = argparse.ArgumentParser(description="Упаковка проекта для Air-Gap")
    parser.add_argument(
        "--project",
        type=Path,
        default=None,
        help="Корень проекта (по умолчанию — каталог скрипта, поднятый до git-корня)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Каталог для архивов (по умолчанию рядом с проектом)",
    )
    args = parser.parse_args()

    # Автоопределение корня проекта: поднимаемся от скрипта вверх, ищем .git
    if args.project is None:
        here = Path(__file__).resolve().parent
        for candidate in [here, *here.parents]:
            if (candidate / ".git").exists() or (candidate / "docker-compose.yml").exists():
                args.project = candidate
                break
        else:
            args.project = Path.cwd()

    if not args.project.is_dir():
        log(f"✗ Каталог проекта не найден: {args.project}")
        return 1

    # Если output не задан, создаём рядом с проектом
    if args.output is None:
        args.output = args.project.parent / f"{args.project.name}-airgap"

    args.output.mkdir(parents=True, exist_ok=True)

    log(f"=== Упаковка проекта ===")
    log(f"Проект:  {args.project}")
    log(f"Вывод:   {args.output}")
    log(f"Исключения (папки): {', '.join(sorted(EXCLUDE_DIRS))}")
    log(f"Исключения (файлы): *{', *'.join(sorted(EXCLUDE_SUFFIXES))}")

    # Проверяем Docker
    if shutil.which("docker") is None:
        log("✗ Docker не найден в PATH")
        return 1

    try:
        subprocess.run(["docker", "info"], check=True, capture_output=True, text=True)
    except subprocess.CalledProcessError:
        log("✗ Docker не запущен или недоступен")
        return 1

    # 1. Архивация исходников
    log("\n[1/3] Архивация исходников...")
    src_archive = archive_sources(args.project, args.output)
    log(f"  ✓ {src_archive.name} ({human_size(src_archive.stat().st_size)})")

    # 2. Сбор и архивация Docker-образов
    log("\n[2/3] Сбор локальных Docker-образов...")
    images = collect_local_images()
    log(f"  Найдено образов: {len(images)}")

    archives = [src_archive]
    if images:
        log("\n[3/3] Сохранение Docker-образов...")
        img_archive = archive_images(images, args.output)
        if img_archive:
            log(f"  ✓ {img_archive.name} ({human_size(img_archive.stat().st_size)})")
            archives.append(img_archive)
    else:
        log("\n[3/3] Пропуск — нет образов")

    # 3. Контрольные суммы
    log("\nФиксация контрольных сумм...")
    checksums_file = write_checksums(archives, args.output)
    log(f"  ✓ {checksums_file.name}")

    # Итог
    log("\n=== Готово ===")
    log(f"Архивы в: {args.output.resolve()}")
    log("\nНа целевой стороне:")
    log(f"  sha256sum -c {checksums_file.name}")
    log(f"  tar -xzf {src_archive.name}")
    if len(archives) > 1:
        log(f"  docker load -i {archives[1].name}")

    return 0


if __name__ == "__main__":
    sys.exit(main())