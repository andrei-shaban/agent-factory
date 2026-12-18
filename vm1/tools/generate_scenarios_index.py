# vm1/tools/generate_scenarios_index.py
"""
Контекст: генератор лёгкого индекса сценариев для периметра (SSOT §3.7.1,
interfaces.md v0.3 §18 «Статика каталога»).

Роль: читает манифесты сценариев из каталога bind-mount и собирает
scenarios.json — статический артефакт, который nginx ВМ №1 отдаёт панели.
Панель фильтрует его по группам только для отображения; принуждение доступа
остаётся на воркере, поэтому индекс не является механизмом защиты.

Ключевые ограничения:
  - состав полей ровно тот, что читает CatalogPage и перечисляет §18:
    идентификатор, версия, группа доступа, описание, когда применять и не
    применять, режим запуска, профили модели, формы контроля, жизненный цикл,
    дайджест, замена для устаревших;
  - дайджест — sha256 сырых байтов файла манифеста с префиксом "sha256:", как
    считает индекс воркера; расхождение было бы видно оператору в карточке;
  - в индекс попадают сценарии всех жизненных циклов: устаревшие показываются
    в каталоге с запретом запуска, а не скрываются;
  - файлы без поля kind (схемы JSON) пропускаются, как в индексе воркера;
  - вывод — UTF-8 без BOM: BOM ломает разбор JSON в браузере;
  - скрипт автономен: не импортирует пакет воркера, чтобы запускаться на
    хосте развёртывания без его зависимостей; нужен только PyYAML.

Запуск: python generate_scenarios_index.py --manifests <каталог> --out <файл>
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover - подсказка окружению развёртывания
    sys.stderr.write(
        "Для генерации индекса нужен PyYAML: python -m pip install pyyaml\n"
    )
    raise SystemExit(2)

MANIFEST_SUFFIXES = {".yaml", ".yml", ".json"}
REQUIRED = ("id", "version", "kind", "lifecycle")


def _hitl_forms(doc: dict) -> list[str]:
    nodes = (doc.get("composition") or {}).get("nodes") or []
    forms: list[str] = []
    for node in nodes:
        if isinstance(node, dict) and node.get("type") == "hitl" and node.get("form"):
            forms.append(str(node["form"]))
    return forms


def _entry(path: Path, raw: bytes, doc: dict) -> dict:
    access_group = doc.get("access_group") or f"fab-{doc.get('id', '')}"
    return {
        "id": str(doc["id"]),
        "version": str(doc["version"]),
        "access_group": str(access_group),
        "description": str(doc.get("description", "")),
        "when_to_use": str(doc.get("when_to_use", "")),
        "when_not_to_use": str(doc.get("when_not_to_use", "")),
        "trigger_mode": str((doc.get("trigger") or {}).get("mode", "operator")),
        "requires_model_profiles": list(
            (doc.get("requires") or {}).get("model_profiles") or []
        ),
        "hitl_forms": _hitl_forms(doc),
        "lifecycle": str(doc.get("lifecycle", "active")),
        "digest": "sha256:" + hashlib.sha256(raw).hexdigest(),
        "supersedes": doc.get("supersedes"),
    }


def build_index(manifests_root: Path) -> dict:
    entries: list[dict] = []
    for path in sorted(
        p
        for p in manifests_root.rglob("*")
        if p.is_file() and p.suffix.lower() in MANIFEST_SUFFIXES
    ):
        raw = path.read_bytes()
        doc = yaml.safe_load(raw.decode("utf-8-sig"))
        if not isinstance(doc, dict) or doc.get("kind") != "scenario":
            continue
        missing = [key for key in REQUIRED if not doc.get(key)]
        if missing:
            raise SystemExit(
                f"Манифест {path} не содержит обязательных полей: {', '.join(missing)}"
            )
        entries.append(_entry(path, raw, doc))
    entries.sort(key=lambda item: (item["id"], item["version"]))
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "scenarios": entries,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--manifests",
        type=Path,
        default=Path("../vm2/manifests"),
        help="Каталог манифестов (bind-mount воркера)",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("../rendered/scenarios.json"),
        help="Куда записать индекс для nginx",
    )
    args = parser.parse_args()

    if not args.manifests.is_dir():
        raise SystemExit(f"Каталог манифестов не найден: {args.manifests}")
    if args.out.exists() and args.out.is_dir():
        raise SystemExit(
            f"Цель является каталогом (артефакт прежнего bind-mount): {args.out}. "
            "Удалите каталог перед генерацией."
        )

    index = build_index(args.manifests)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps(index, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Индекс записан: {args.out} (сценариев: {len(index['scenarios'])})")


if __name__ == "__main__":
    main()