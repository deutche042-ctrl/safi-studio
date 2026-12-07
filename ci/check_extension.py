#!/usr/bin/env python3
"""Static policy gate for the MV3 extension.

Checks the manifest, referenced files, CSP, permission allowlist, and that no
remote code/URLs slipped into the shipped JavaScript or HTML.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
MANIFEST = EXT / "manifest.json"

ALLOWED_PERMISSIONS = {
    "tabCapture",
    "offscreen",
    "storage",
    "activeTab",
    "tabs",
    "scripting",
}
REQUIRED_FILES = [
    "background.js",
    "offscreen.html",
    "offscreen.js",
    "popup.html",
    "popup.js",
    "styles.css",
    "dsp-worker.js",
    "worklets/ring-buffer-worklet.js",
    "shared/protocol.js",
    "shared/state-machine.js",
    "shared/pipeline.js",
    "shared/controller.js",
    "shared/memory-governor.js",
    "_locales/ar/messages.json",
    "_locales/en/messages.json",
]
REMOTE_URL = re.compile(r"https?://", re.IGNORECASE)

errors: list[str] = []


def fail(message: str) -> None:
    errors.append(message)


def check_manifest() -> None:
    if not MANIFEST.is_file():
        fail("extension/manifest.json is missing")
        return
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))

    if manifest.get("manifest_version") != 3:
        fail("manifest_version must be 3")
    if int(manifest.get("minimum_chrome_version", "0")) < 116:
        fail("minimum_chrome_version must be at least 116")

    permissions = set(manifest.get("permissions", []))
    extra = permissions - ALLOWED_PERMISSIONS
    if extra:
        fail(f"permissions outside the allowlist: {sorted(extra)}")
    if manifest.get("host_permissions"):
        fail("host_permissions must stay empty")

    background = manifest.get("background", {})
    if background.get("type") != "module":
        fail("background service worker must be an ES module")
    if background.get("service_worker") != "background.js":
        fail("background.service_worker must be background.js")

    csp = manifest.get("content_security_policy", {}).get("extension_pages", "")
    if "'wasm-unsafe-eval'" not in csp:
        fail("CSP must allow wasm-unsafe-eval")
    if "script-src 'self'" not in csp:
        fail("CSP must restrict scripts to 'self'")
    if "http" in csp:
        fail("CSP must not reference remote origins")

    if manifest.get("action", {}).get("default_popup") != "popup.html":
        fail("action.default_popup must be popup.html")

    if manifest.get("default_locale") not in {"ar", "en"}:
        fail("default_locale must be ar or en")
    for field in ("name", "description"):
        value = manifest.get(field, "")
        if not (value.startswith("__MSG_") and value.endswith("__")):
            fail(f"{field} must use a __MSG_ placeholder")


def check_locales() -> None:
    locale_keys: dict[str, set[str]] = {}
    for locale in ("ar", "en"):
        path = EXT / "_locales" / locale / "messages.json"
        if not path.is_file():
            fail(f"missing locale: {locale}")
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            fail(f"invalid JSON in {locale}/messages.json")
            continue
        if not data:
            fail(f"empty locale: {locale}")
            continue
        for key, entry in data.items():
            if not isinstance(entry, dict) or not entry.get("message"):
                fail(f"{locale}.{key} must have a message")
        locale_keys[locale] = set(data)

    if len(locale_keys) == 2 and locale_keys["ar"] != locale_keys["en"]:
        fail(f"locale key mismatch: {sorted(locale_keys['ar'] ^ locale_keys['en'])}")

    popup = (EXT / "popup.html").read_text(encoding="utf-8")
    used = set(re.findall(r'data-i18n="([^"]+)"', popup))
    used |= set(re.findall(r'data-i18n-aria-label="([^"]+)"', popup))
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    default_locale = manifest.get("default_locale", "ar")
    missing = used - locale_keys.get(default_locale, set())
    if missing:
        fail(f"popup uses missing i18n keys: {sorted(missing)}")


def check_files() -> None:
    for relative in REQUIRED_FILES:
        if not (EXT / relative).is_file():
            fail(f"missing extension file: {relative}")


def check_no_remote_code() -> None:
    for path in sorted(EXT.rglob("*")):
        if path.suffix not in {".js", ".mjs", ".html", ".css", ".json"}:
            continue
        if "tests" in path.parts or "node_modules" in path.parts:
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for match in REMOTE_URL.finditer(text):
            fail(f"remote URL in {path.relative_to(EXT)}: {match.group(0)}")


def check_inline_scripts() -> None:
    for path in sorted(EXT.rglob("*.html")):
        text = path.read_text(encoding="utf-8", errors="replace")
        for tag in re.findall(r"<script\b[^>]*>", text, flags=re.IGNORECASE):
            if "src=" not in tag:
                fail(f"inline <script> violates CSP in {path.relative_to(EXT)}")


def main() -> int:
    check_manifest()
    check_files()
    check_locales()
    check_no_remote_code()
    check_inline_scripts()

    if errors:
        print("extension gate: FAILED", file=sys.stderr)
        for message in errors:
            print(f"  - {message}", file=sys.stderr)
        return 1

    print("extension gate: OK")
    print("  manifest: MV3, Chrome >= 116, module service worker")
    print("  permissions: allowlisted, no host_permissions")
    print("  CSP: self + wasm-unsafe-eval, no inline scripts")
    print("  no remote URLs in shipped code")
    print("  i18n: ar/en locales match, popup keys resolve")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
