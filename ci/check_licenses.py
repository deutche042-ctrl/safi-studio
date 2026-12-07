#!/usr/bin/env python3
"""License and model-policy gate for safi-studio.

Runs on GitHub Actions only. Fails the build when:
  - a dependency uses a license outside the allowlist;
  - vendored files drift from their pinned SHA-256;
  - a model exceeds the 500 MB ceiling or scores below 6.5/10.
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEPENDENCIES = ROOT / "ci" / "dependencies.json"
MODEL_REGISTRY = ROOT / "models" / "registry.json"
MODEL_CEILING_MB = 500.0
MODEL_MIN_QUALITY = 6.5

ALLOWED_LICENSES = {
    "Apache-2.0",
    "MIT",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "MPL-2.0",
}
FORBIDDEN_MARKERS = (
    "GPL",
    "AGPL",
    "LGPL",
    "Commons Clause",
    "NonCommercial",
    "Non-Commercial",
    "Proprietary",
    "UNLICENSED",
)

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def check_project_license() -> None:
    license_file = ROOT / "LICENSE"
    if not license_file.is_file():
        fail("LICENSE is missing")
        return
    text = license_file.read_text(encoding="utf-8", errors="replace")
    if "Apache License" not in text or "Version 2.0" not in text:
        fail("LICENSE is not Apache-2.0")
    if not (ROOT / "NOTICE").is_file():
        fail("NOTICE is missing")


def check_dependencies() -> None:
    if not DEPENDENCIES.is_file():
        fail(f"missing {DEPENDENCIES.relative_to(ROOT)}")
        return
    data = json.loads(DEPENDENCIES.read_text(encoding="utf-8"))
    components = data.get("components", [])
    if not components:
        fail("dependency list is empty")

    for component in components:
        name = component.get("name", "<unnamed>")
        license_id = component.get("license", "")
        if license_id not in ALLOWED_LICENSES:
            fail(f"{name}: license '{license_id}' is not allowed")
        for marker in FORBIDDEN_MARKERS:
            if marker.lower() in license_id.lower():
                fail(f"{name}: forbidden license marker '{marker}'")

        path = ROOT / component.get("path", "")
        if not component.get("path") or not path.is_dir():
            fail(f"{name}: vendored path is missing")
            continue

        license_file = next(
            (candidate for candidate in (path / "LICENSE", path / "COPYING")
             if candidate.is_file()),
            None,
        )
        if license_file is None:
            fail(f"{name}: LICENSE/COPYING not found in {path.relative_to(ROOT)}")

        for filename, expected in component.get("files", {}).items():
            target = path / filename
            if not target.is_file():
                fail(f"{name}: missing file {filename}")
                continue
            actual = sha256(target)
            if actual != expected:
                fail(f"{name}: {filename} hash drifted ({actual[:12]}...)")


def check_models() -> None:
    if not MODEL_REGISTRY.is_file():
        fail("models/registry.json is missing")
        return
    registry = json.loads(MODEL_REGISTRY.read_text(encoding="utf-8"))
    models = registry.get("models", [])
    for model in models:
        name = model.get("name", "<unnamed>")
        size_mb = model.get("size_mb")
        quality = model.get("quality")
        license_id = model.get("license", "")

        if not isinstance(size_mb, (int, float)):
            fail(f"model {name}: size_mb must be numeric")
        elif size_mb > MODEL_CEILING_MB:
            fail(f"model {name}: {size_mb} MB exceeds the {MODEL_CEILING_MB:g} MB ceiling")

        if not isinstance(quality, (int, float)):
            fail(f"model {name}: quality must be numeric")
        elif quality < MODEL_MIN_QUALITY:
            fail(f"model {name}: quality {quality} is below {MODEL_MIN_QUALITY:g}/10")

        if license_id not in ALLOWED_LICENSES:
            fail(f"model {name}: license '{license_id}' is not allowed")
        if not model.get("source"):
            fail(f"model {name}: source is missing")
        checksum = model.get("sha256", "")
        if checksum and (len(checksum) != 64 or any(c not in "0123456789abcdef" for c in checksum)):
            fail(f"model {name}: sha256 is malformed")


def main() -> int:
    check_project_license()
    check_dependencies()
    check_models()

    if errors:
        print("license gate: FAILED", file=sys.stderr)
        for message in errors:
            print(f"  - {message}", file=sys.stderr)
        return 1

    print("license gate: OK")
    print("  project: Apache-2.0")
    print("  dependencies: allowlisted, hashes pinned")
    registry = json.loads(MODEL_REGISTRY.read_text(encoding="utf-8"))
    registered = len(registry.get("models", []))
    print(f"  models: {registered} registered (ceiling and quality rule enforced)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
