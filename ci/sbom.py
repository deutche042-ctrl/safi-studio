#!/usr/bin/env python3
"""Emit a CycloneDX 1.5 SBOM for the safi-studio source tree.

No network access. Inputs are ci/dependencies.json and models/registry.json.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEPENDENCIES = ROOT / "ci" / "dependencies.json"
MODELS = ROOT / "models" / "registry.json"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    dependencies = json.loads(DEPENDENCIES.read_text(encoding="utf-8"))
    models = json.loads(MODELS.read_text(encoding="utf-8")).get("models", [])

    components = [
        {
            "type": "library",
            "bom-ref": "pkg:github/mborgerding/kissfft@131.1.0",
            "name": "kissfft",
            "version": "131.1.0",
            "licenses": [{"license": {"id": "BSD-3-Clause"}}],
            "externalReferences": [
                {"type": "vcs", "url": "https://github.com/mborgerding/kissfft"}
            ],
            "hashes": [
                {
                    "alg": "SHA-256",
                    "content": sha256(
                        ROOT / dependency["path"] / filename
                    ),
                }
                for dependency in dependencies["components"]
                for filename in dependency.get("files", {})
            ],
        }
    ]

    for model in models:
        components.append(
            {
                "type": "machine-learning-model",
                "bom-ref": f"model:{model['name']}",
                "name": model["name"],
                "version": str(model.get("version", "unspecified")),
                "licenses": [{"license": {"id": model.get("license", "NOASSERTION")}}],
            }
        )

    sbom = {
        "bomFormat": "CycloneDX",
        "specVersion": "1.5",
        "serialNumber": f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, 'safi-studio-sbom')}",
        "version": 1,
        "metadata": {
            "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "component": {
                "type": "application",
                "bom-ref": "pkg:generic/safi-studio@0.1.0",
                "name": "safi-studio",
                "version": "0.1.0",
                "licenses": [{"license": {"id": "Apache-2.0"}}],
            },
        },
        "components": components,
    }
    print(json.dumps(sbom, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
