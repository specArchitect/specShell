"""Install pinned notices offline and report discrepancies in the exported Flatpak."""

import hashlib
import json
import os
from contextlib import ExitStack
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
APP_ID = "io.github.specarchitect.specshell"
LICENSES = Path("share/licenses") / APP_ID
BASE_LICENSES = Path("share/licenses/org.electronjs.Electron2.BaseApp")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def checked_bytes(path, digest):
    if path.resolve() != path or not stat.S_ISREG(path.stat().st_mode):
        raise ValueError("linked or non-regular file")
    data = path.read_bytes()
    if not data:
        raise ValueError("empty file")
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("SHA-256 mismatch")
    return data


def original(app, name, component, filename, digest, components, packages):
    if not component.get("source"):
        raise ValueError("unresolved upstream source")
    if "lockedVersion" in component:
        version = packages.get("node_modules/" + name, {}).get("version")
        if version != component["lockedVersion"]:
            raise ValueError(f"stale notice pin for locked version {version}")
    parent = component.get("embeddedIn")
    if parent:
        # The BaseApp's Go executable embeds these modules. Do not silently
        # apply the old dependency list to a replacement binary.
        try:
            checked_bytes(app / "bin" / parent, components[parent]["binarySha256"])
        except (KeyError, OSError, ValueError) as exc:
            raise ValueError(f"unverified {parent} executable: {exc}") from exc
    if name == "specshell":
        directory = ROOT
    elif name == "electron":
        directory = app / "lib" / APP_ID
    elif "supplement" in component:
        directory = HERE / "supplements" / component["supplement"]
    else:
        # asar-go's pinned LICENSE is byte-identical to its parent project's.
        directory = app / BASE_LICENSES / (parent or name)
    return checked_bytes(directory / filename, digest)


def entries(app, components):
    packages = read_json(ROOT / "package-lock.json")["packages"]
    for name, component in components.items():
        for filename, digest in component["files"].items():
            relative = None
            try:
                parts = (name, filename, component.get("supplement", name), component.get("embeddedIn", name))
                if not all(isinstance(part, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", part) for part in parts):
                    raise ValueError(f"invalid notice path for {name!r}: {filename!r}")
                relative = LICENSES / ("" if name == "specshell" else name) / filename
                data = original(app, name, component, filename, digest, components, packages)
                error = None
            except (FileNotFoundError, NotADirectoryError):
                data, error = None, "missing original"
            except (KeyError, OSError, ValueError) as exc:
                data, error = None, str(exc)
            yield name, component.get("noticeSource") or component.get("source"), relative, digest, data, error


def install(app, components):
    for _, _, relative, _, data, _ in entries(app, components):
        if data is None:
            continue
        destination = app / relative
        try:
            if destination.resolve() != destination:
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            # Only expose complete files. A conflicting destination is never
            # overwritten, even if it is a link to another component.
            with tempfile.NamedTemporaryFile(dir=destination.parent) as output:
                output.write(data)
                output.flush()
                os.fchmod(output.fileno(), 0o644)
                os.link(output.name, destination)
        except OSError:
            # Inspect the resulting tree outside the builder's module cache.
            # This also reports missing copies on a cache hit, just once.
            continue


def deploy(bundle, work, branch):
    env = os.environ.copy()
    for key in ("HOME", "FLATPAK_USER_DIR", "FLATPAK_SYSTEM_DIR", "FLATPAK_CONFIG_DIR",
                "FLATPAK_SYSTEM_CACHE_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"):
        directory = work / key
        directory.mkdir(mode=0o700)
        env[key] = str(directory)

    def flatpak(*args):
        result = subprocess.run(["flatpak", *args], env=env, text=True, capture_output=True)
        if result.returncode:
            raise ValueError(f"flatpak {args[0]} exited {result.returncode}: {result.stderr.strip()}")
        return result.stdout.strip()

    flatpak("install", "--user", "--bundle", "--no-deps", "--no-related", "--noninteractive", str(bundle))
    location = Path(flatpak("info", "--user", "--show-location", APP_ID, branch)).resolve(strict=True)
    if not location.is_relative_to(work / "FLATPAK_USER_DIR"):
        raise ValueError("deployment outside private installation")
    return location / "files"


def status(path, digest):
    try:
        checked_bytes(path, digest)
        return "included"
    except (FileNotFoundError, NotADirectoryError):
        return "omitted (missing file)"
    except OSError as exc:
        return f"unverified ({exc.strerror})"
    except ValueError as exc:
        return f"invalid ({exc})"


def inspect(bundle, staged, manifest):
    # Recheck source files even if the private deployment fails. Never derive
    # the expected inventory from the files that happened to be copied.
    expected = list(entries(staged, manifest["components"]))
    branch = "unknown branch"
    issues = []
    with ExitStack() as stack:
        try:
            branch = read_json(staged / "manifest.json")["branch"]
            scratch = ROOT.parent / "internal"
            scratch.mkdir(exist_ok=True)
            work = stack.enter_context(tempfile.TemporaryDirectory(prefix="notice-check-", dir=scratch))
            files = deploy(bundle, Path(work), branch)
            actual = read_json(files / "manifest.json")
            if actual["id"] != APP_ID or actual["branch"] != branch:
                raise ValueError("unexpected application or branch")
            if actual.get("base-commit") != manifest["baseCommit"]:
                issues.append(f"BaseApp changed from {manifest['baseCommit']} to "
                              f"{actual.get('base-commit')}; inherited coverage unverified")
        except (OSError, ValueError, KeyError) as exc:
            files = None
            issues.append(f"bundle contents unverified: {exc}")

        for name, source, relative, digest, _, error in expected:
            label = f"{name} ({source or 'unknown revision'})"
            if relative is None:
                issues.append(f"{label}: {error}; skipped")
                continue
            observed = status(files / relative, digest) if files else "unverified"
            if error:
                reason = f"source: {error}"
            elif (copy := status(staged / relative, digest)) != "included":
                reason = f"embedding failed: {copy}"
            elif files and observed != "included":
                reason = "bundle discrepancy"
            else:
                continue
            issues.append(f"{label} → /app/{relative}: {reason}; {observed}")
    label = f"{bundle.name} ({APP_ID}, {branch})"
    if issues:
        print(f"Warning: Flatpak notices for {label}:\n  " + "\n  ".join(issues), file=sys.stderr)
    else:
        print(f"Verified {len(expected)} notice files in {label}")


if __name__ == "__main__":
    try:
        inventory = read_json(HERE / "manifest.json")
        if not inventory["components"]:
            raise ValueError("empty notice inventory")
        if sys.argv[1] == "install":
            install(Path(sys.argv[2]).resolve(), inventory["components"])
        elif sys.argv[1] == "inspect":
            inspect(Path(sys.argv[2]), Path(sys.argv[3]).resolve(), inventory)
        else:
            raise SystemExit("Expected install or inspect")
    except (OSError, KeyError, ValueError) as exc:
        if sys.argv[1] == "inspect":
            print(f"Warning: Flatpak notices for {Path(sys.argv[2]).name} unverified: {exc}", file=sys.stderr)
