# vm2/worker/app/manifests.py
"""
Индекс манифестов и предикат доступа (ВМ №2).

Роль по SSOT §3.7.1: воркер читает манифесты напрямую из файлов bind-mount
(MANIFESTS_PATH) и строит in-memory индекс при старте. Отдельной БД и каталога
для манифестов в платформе нет. Пара (id, version) immutable — дубликат считается
ошибкой контракта, а не перезаписью.

Доступ (§3.7.2): видимость определяется AD-группами, access_group ∈ групп
пользователя. Для сценария действует конвенция fab-{scenario_id}, если группа
не переопределена; для алгоритма access_group обязателен. Проверка
детерминированная и выполняется до сборки контекста модели: запрещённые
манифесты модели не подаются (§3.7.6).

Прогрессивное раскрытие (§3.7.5): наружу отдаётся метаданные-блок без примеров;
полный манифест — только после выбора. Токен-лимит и эталоны выбора — CI-гейты
(§3.7.7), здесь не проверяются.

Модуль не пишет в БД и не публикует события: применение отказа и аудит —
уровень задач воркера.
"""

import hashlib
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import structlog

logger = structlog.get_logger()

MANIFEST_SUFFIXES = {".yaml", ".yml", ".json"}
DEFAULT_MANIFESTS_PATH = "/app/manifests"
MAX_TOOLS_PER_NODE = 12

_SCENARIO_REQUIRED = ("id", "version", "kind", "access_group", "lifecycle")
_ALGORITHM_REQUIRED = ("id", "version", "kind", "access_group", "visibility", "class", "execution", "lifecycle")


class ManifestError(Exception):
    """Нарушение контракта манифеста: индекс не может быть построен."""


class AccessDenied(Exception):
    """Детерминированный отказ доступа; фиксируется в аудите уровнем задач."""

    def __init__(self, manifest_id: str, version: str, access_group: str):
        self.manifest_id = manifest_id
        self.version = version
        self.access_group = access_group
        super().__init__(
            f"Access denied: {manifest_id}@{version} requires group '{access_group}'"
        )


@dataclass(frozen=True)
class Manifest:
    id: str
    version: str
    kind: str
    digest: str
    path: Path
    doc: Dict[str, Any]

    @property
    def access_group(self) -> str:
        return self.doc["access_group"]

    @property
    def lifecycle(self) -> str:
        return self.doc.get("lifecycle", "active")

    @property
    def visibility(self) -> str:
        return self.doc.get("visibility", "internal")

    @property
    def ref(self) -> str:
        return f"{self.id}@{self.version}"

    def model_block(self) -> Dict[str, Any]:
        """Метаданные для модели без примеров: полное раскрытие — после выбора."""
        if self.kind == "algorithm":
            block = dict(self.doc.get("llm") or {})
            block.pop("examples", None)
            block.update({
                "ref": self.ref,
                "class": self.doc.get("class"),
                "execution": self.doc.get("execution"),
                "io": self.doc.get("io"),
            })
            return block
        return {
            "ref": self.ref,
            "description": self.doc.get("description", ""),
            "when_to_use": self.doc.get("when_to_use", ""),
            "when_not_to_use": self.doc.get("when_not_to_use", ""),
            "requires": self.doc.get("requires") or {},
        }


def _default_access_group(manifest_id: str) -> str:
    return f"fab-{manifest_id}"


class ManifestIndex:
    def __init__(self, root: Optional[Path] = None):
        self._root = Path(root or os.getenv("MANIFESTS_PATH", DEFAULT_MANIFESTS_PATH))
        self._by_pair: Dict[Tuple[str, str], Manifest] = {}
        self._loaded = False

    @property
    def root(self) -> Path:
        return self._root

    def load(self) -> int:
        """Полная загрузка индекса; вызывается при старте воркера."""
        try:
            import yaml
        except ImportError as exc:
            raise ManifestError(
                "PyYAML is required to read manifests: python -m pip install pyyaml"
            ) from exc

        if not self._root.is_dir():
            raise ManifestError(f"Manifests directory not found: {self._root}")

        by_pair: Dict[Tuple[str, str], Manifest] = {}
        files = sorted(
            p for p in self._root.rglob("*")
            if p.is_file() and p.suffix.lower() in MANIFEST_SUFFIXES
        )

        for path in files:
            raw = path.read_bytes()
            try:
                doc = yaml.safe_load(raw.decode("utf-8-sig"))
            except Exception as exc:
                raise ManifestError(f"Manifest is not readable: {path} ({exc})") from exc

            if not isinstance(doc, dict) or "kind" not in doc:
                logger.info("Skipping non-manifest file", path=str(path))
                continue

            kind = doc.get("kind")
            if kind not in ("scenario", "algorithm"):
                raise ManifestError(f"Unknown manifest kind '{kind}' in {path}")

            required = _SCENARIO_REQUIRED if kind == "scenario" else _ALGORITHM_REQUIRED
            effective = dict(doc)
            if kind == "scenario" and not effective.get("access_group"):
                effective["access_group"] = _default_access_group(str(effective.get("id", "")))

            missing = [k for k in required if not effective.get(k)]
            if missing:
                raise ManifestError(
                    f"Manifest {path} is missing required fields: {', '.join(missing)}"
                )

            pair = (str(effective["id"]), str(effective["version"]))
            if pair in by_pair:
                raise ManifestError(
                    f"Duplicate immutable pair (id, version): {pair[0]}@{pair[1]} "
                    f"({by_pair[pair].path} and {path})"
                )

            by_pair[pair] = Manifest(
                id=pair[0],
                version=pair[1],
                kind=kind,
                digest="sha256:" + hashlib.sha256(raw).hexdigest(),
                path=path,
                doc=effective,
            )

        self._by_pair = by_pair
        self._loaded = True
        logger.info(
            "Manifest index built",
            root=str(self._root),
            scenarios=sum(1 for m in by_pair.values() if m.kind == "scenario"),
            algorithms=sum(1 for m in by_pair.values() if m.kind == "algorithm"),
        )
        return len(by_pair)

    def reload(self) -> int:
        self._loaded = False
        return self.load()

    def _ensure_loaded(self) -> None:
        if not self._loaded:
            self.load()

    def get(self, kind: str, manifest_id: str, version: Optional[str] = None) -> Optional[Manifest]:
        self._ensure_loaded()
        if version is not None:
            return self._by_pair.get((str(manifest_id), str(version)))
        candidates = [
            m for m in self._by_pair.values()
            if m.kind == kind and m.id == manifest_id and m.lifecycle == "active"
        ]
        if not candidates:
            return None
        return sorted(candidates, key=lambda m: m.version)[-1]

    def scenario(self, scenario_id: str, version: Optional[str] = None) -> Optional[Manifest]:
        return self.get("scenario", scenario_id, version)

    def algorithm(self, ref: str) -> Optional[Manifest]:
        """Точный ref вида id@version; версия обязательна (§3.7.4)."""
        if "@" not in ref:
            raise ManifestError(f"Algorithm ref must be id@version, got '{ref}'")
        manifest_id, version = ref.rsplit("@", 1)
        return self.get("algorithm", manifest_id, version)

    def has_access(self, manifest: Manifest, groups: List[str]) -> bool:
        return manifest.access_group in (groups or [])

    def require_access(self, manifest: Manifest, groups: List[str]) -> None:
        if not self.has_access(manifest, groups):
            raise AccessDenied(manifest.id, manifest.version, manifest.access_group)

    def visible_scenarios(self, groups: List[str]) -> List[Manifest]:
        self._ensure_loaded()
        return sorted(
            (
                m for m in self._by_pair.values()
                if m.kind == "scenario"
                and m.lifecycle == "active"
                and self.has_access(m, groups)
            ),
            key=lambda m: (m.id, m.version),
        )

    def public_algorithms(self, groups: List[str]) -> List[Manifest]:
        """visibility: internal не публикуется в общем списке (§3.7.2)."""
        self._ensure_loaded()
        return sorted(
            (
                m for m in self._by_pair.values()
                if m.kind == "algorithm"
                and m.lifecycle == "active"
                and m.visibility == "public"
                and self.has_access(m, groups)
            ),
            key=lambda m: (m.id, m.version),
        )

    def scenario_allowlist(self, scenario: Manifest, groups: List[str]) -> List[Manifest]:
        """
        Разрешённые пользователю алгоритмы, объявленные сценарием.
        Запрещённые манифесты в контекст модели не попадают (§3.7.6).
        """
        self._ensure_loaded()
        nodes = (scenario.doc.get("composition") or {}).get("nodes") or []
        refs = [
            n["ref"] for n in nodes
            if isinstance(n, dict) and n.get("type") == "algorithm" and n.get("ref")
        ]

        allowed: List[Manifest] = []
        for ref in refs:
            manifest = self.algorithm(ref)
            if manifest is None:
                raise ManifestError(
                    f"Scenario {scenario.ref} references unresolved algorithm '{ref}'"
                )
            if self.has_access(manifest, groups):
                allowed.append(manifest)

        if len(allowed) > MAX_TOOLS_PER_NODE:
            logger.warning(
                "Allowlist exceeds per-node tool cap; grouping/routing required",
                scenario=scenario.ref,
                count=len(allowed),
                cap=MAX_TOOLS_PER_NODE,
            )
        return allowed


manifest_index = ManifestIndex()