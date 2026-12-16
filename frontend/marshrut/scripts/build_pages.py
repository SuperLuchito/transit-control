"""Export the interactive Marshrut client and two public SIM/MATH replays."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

WEB = Path(__file__).resolve().parents[1]
ROOT = WEB.parents[1]
sys.path.insert(0, str(ROOT))
from backend.app.scripts.run_sim import run


def export_runs(destination: Path, cache: Path) -> None:
    manifest = {}
    for preset, trips in (("surgut-showcase", 4), ("surgut-100", 200)):
        key = run(cache, {"preset": preset})
        source = cache / key
        data = json.loads((source / "run.json").read_text(encoding="utf-8"))
        if (data["id"] != preset or data["mode"] != "computed" or data["run_id"] != key
                or len(data["trips"]) != trips or len(data["deliveries"]) != data["meta"]["deliveries"]):
            raise ValueError(f"Incomplete run for {preset}")
        package = destination / key
        package.mkdir(parents=True)
        for name in ("run.json", "qa-ground-truth.json"):
            shutil.copyfile(source / name, package / name)
        manifest[preset] = key
        print(preset, trips, "trips,", len(data["deliveries"]), "deliveries", flush=True)
    (destination / "index.json").write_text(json.dumps(manifest), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="/transit-control")
    parser.add_argument("--output", type=Path, default=ROOT / "dist/pages/transit-control")
    args = parser.parse_args()
    if not re.fullmatch(r"/[A-Za-z0-9_-]+", args.base):
        parser.error("--base must be a single project path, e.g. /transit-control")
    if args.output.exists():
        parser.error("Choose a new output directory")
    args.output.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=args.output.parent) as tmp:
        stage = Path(tmp).resolve()
        # Isolate the static build from the live Next.js API, environment files and .next.
        for name in ("components", "lib", "public", "data", "node_modules"):
            shutil.copytree(WEB / name, stage / name, symlinks=True)
        shutil.copytree(WEB / "app", stage / "app", ignore=shutil.ignore_patterns("api"))
        for name in ("package.json", "package-lock.json", "next.config.ts", "tsconfig.json"):
            shutil.copyfile(WEB / name, stage / name)
        env = os.environ | {"NEXT_PUBLIC_DEMO_BASE": args.base, "NEXT_TELEMETRY_DISABLED": "1"}
        subprocess.run(["npm", "run", "build"], cwd=stage, env=env, check=True)
        output = stage / "out"
        export_runs(output / "runs", ROOT / "data/generated/pages-cache")
        (output / ".nojekyll").touch()
        output.rename(args.output.resolve())
    print("Pages:", args.output)


if __name__ == "__main__":
    main()
