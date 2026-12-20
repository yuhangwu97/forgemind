"""Create and verify local preview archives from a macOS arm64 release build."""
import hashlib
import json
import os
import platform
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
BIN = ROOT / "target/release/forgemind"
BASE = ["README.md", "README.en.md", "docs/forgemind.svg", "docs/*.png", "docs/*.md", "安装本地模型.command",
        "启动 ForgeMind.command", "启动库存补货.command", "examples/*.yaml", "examples/business-api.py",
        "examples/request-register.mjs", "examples/customer-followup.mjs", "examples/service-coverage.mjs",
        "启动三场景演练.command", "examples/department-services.mjs",
        "examples/local-ledger.mjs", "examples/operations-desk.mjs",
        "scripts/start-dsh.sh", "dsh/*.mjs", "dsh/package*.json", "dsh/DSH-LICENSE",
        "scripts/setup-models-macos.sh", "scripts/macos/*/run.sh", "scripts/macos/*/SOURCES.md"]
SOURCE = BASE + [".gitignore", ".dockerignore", "Dockerfile", "compose.yaml",
                 "Cargo.lock", "Cargo.toml", "package.json", "src/**/*.rs",
                 "web/*.html", "web/*.js", "web/*.css", "docs/.nojekyll",
                 "docs/index.html", "docs/site.css", "docs/site.js",
                 "docs/workflows.html", "docs/workflows.css", "docs/workflows.js", "examples/*.md",
                 "tests/*.py", "tests/*.cjs", "scripts/test.sh", "scripts/dev.sh",
                 "scripts/package-macos.py"]


def notices(packages):
    icons = Path("web/app.js").read_text().split("/* Lucide icons")[1].split("*/")[0]
    yield "Lucide icons\n" + icons
    for pkg in packages:
        if not pkg["source"]:
            continue
        folder = Path(pkg["manifest_path"]).parent
        yield "\n" + "-" * 74
        yield "{} {}  {}".format(pkg["name"], pkg["version"], pkg["license"] or "")
        yield pkg["repository"] or ""
        yield ", ".join(pkg["authors"])
        for path in sorted(folder.iterdir()):
            if path.is_file() and path.name.upper().startswith(("LICENSE", "COPYING", "NOTICE")):
                yield path.name
                yield path.read_text(encoding="utf-8", errors="replace")


def build():
    os.chdir(ROOT)
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Build this preview on an Apple Silicon Mac.")
    subprocess.run(["codesign", "--verify", "--strict", BIN], check=True)
    metadata = json.loads(subprocess.check_output([
        "cargo", "metadata", "--offline", "--locked", "--format-version", "1",
        "--filter-platform", "aarch64-apple-darwin"
    ]))
    packages = metadata["packages"]
    version = next(p["version"] for p in packages if p["id"] == metadata["resolve"]["root"])
    prefix = "forgemind-" + version
    DIST.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=DIST, prefix=".pack-") as tmp:
        sums = []
        for kind in ["source", "macos-arm64"]:
            path = Path(tmp) / (prefix + "-" + kind + ".zip")
            with ZipFile(path, "w", compression=ZIP_DEFLATED) as bundle:
                for pattern in SOURCE if kind == "source" else BASE:
                    files = sorted(Path(".").glob(pattern))
                    if not files:
                        raise ValueError("Missing input " + pattern)
                    for item in files:
                        if item.is_symlink() or not item.is_file():
                            raise ValueError("Invalid input " + str(item))
                        bundle.write(item, Path("forgemind") / item)
                if kind == "macos-arm64":
                    bundle.write(BIN, "forgemind/dist/forgemind")
                    bundle.writestr("forgemind/THIRD-PARTY-NOTICES.txt", "\n".join(notices(packages)))
            with ZipFile(path) as check:
                if check.testzip() is not None:
                    raise ValueError("Archive integrity check failed")
                for name in check.namelist():
                    if str(Path.home()).encode() in check.read(name):
                        raise ValueError("Rebuild with path remapping for " + name)
            sums.append(hashlib.sha256(path.read_bytes()).hexdigest() + "  " + path.name)
        Path(tmp, prefix + "-SHA256SUMS").write_text("\n".join(sums) + "\n")
        for item in Path(tmp).iterdir():
            print(item.name)
            item.replace(DIST / item.name)


if __name__ == "__main__":
    build()
