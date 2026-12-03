"""Shared public-domain helpers for Factory Agents Platform configuration."""

from __future__ import annotations

import re
from pathlib import Path

_DOMAIN_LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", re.IGNORECASE)


def normalize_base_domain(value: str) -> str:
    """Validate a bare DNS domain (no scheme, port, path, or wildcard)."""
    domain = value.strip().rstrip(".").lower()
    if not domain or len(domain) > 253 or "://" in domain or "/" in domain or ":" in domain:
        raise ValueError("BASE_DOMAIN must be a bare DNS domain, e.g. corp.example.com")
    labels = domain.split(".")
    if len(labels) < 2 or any(not _DOMAIN_LABEL.fullmatch(label) for label in labels):
        raise ValueError("BASE_DOMAIN must contain valid DNS labels, e.g. corp.example.com")
    return domain


def read_base_domain(env_path: Path, default: str | None = None) -> str:
    """Read BASE_DOMAIN from a simple Compose/Python .env file."""
    value = None
    if env_path.is_file():
        for raw_line in env_path.read_text(encoding="utf-8-sig").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, raw_value = line.split("=", 1)
            if key.strip() == "BASE_DOMAIN":
                value = raw_value.strip().strip("\"'")
                break
    if not value:
        value = default
    if not value:
        raise ValueError(f"BASE_DOMAIN is not set in {env_path}")
    return normalize_base_domain(value)


def public_hostnames(base_domain: str) -> dict[str, str]:
    domain = normalize_base_domain(base_domain)
    return {
        "factory": f"factory.{domain}",
        "langfuse": f"langfuse.{domain}",
        "langfuse_ingest": f"langfuse-ingest.{domain}",
    }


def public_urls(base_domain: str) -> dict[str, str]:
    hosts = public_hostnames(base_domain)
    return {
        "FACTORY_URL": f"https://{hosts['factory']}",
        "KEYCLOAK_HOSTNAME": f"https://{hosts['factory']}/auth",
        "LANGFUSE_NEXTAUTH_URL": f"https://{hosts['langfuse']}",
        "LANGFUSE_HOST": f"https://{hosts['langfuse_ingest']}",
        "PYPI_MIRROR_URL": f"https://{hosts['factory']}/pypi/simple/",
        "FACTORY_HOSTNAME": hosts["factory"],
        "LANGFUSE_HOSTNAME": hosts["langfuse"],
        "LANGFUSE_INGEST_HOSTNAME": hosts["langfuse_ingest"],
    }


def derived_env_keys() -> set[str]:
    """Keys computed from BASE_DOMAIN that must not be persisted independently."""
    return {
        "FACTORY_URL",
        "FACTORY_CORS_ORIGIN",
        "FACTORY_HOSTNAME",
        "LANGFUSE_HOSTNAME",
        "LANGFUSE_INGEST_HOSTNAME",
        "KEYCLOAK_HOSTNAME",
        "LANGFUSE_NEXTAUTH_URL",
        "LANGFUSE_HOST",
        "PYPI_MIRROR_URL",
    }
