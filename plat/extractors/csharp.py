import hashlib
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

from plat import toolchain
from plat.files import SourceFile

PROJECT = Path(__file__).with_name("dotnet")
ASSEMBLY = "Plat.CSharp.dll"


def extractor_dll(dotnet: str) -> Path:
    sdks = toolchain.run([dotnet, "--list-sdks"])
    majors = [int(major) for major in re.findall(r"^(\d+)\.\d+\.\d+\S*\s+\[", sdks, re.MULTILINE)]
    if not majors:
        raise toolchain.ExtractorFailed("dotnet has no installed SDK")
    framework = f"net{max(majors)}.0"
    sources = {
        path.name: path.read_bytes()
        for path in sorted(PROJECT.iterdir())
        if path.suffix in {".cs", ".csproj"}
    }
    digest = hashlib.sha256(framework.encode() + b"\0")
    for name, data in sources.items():
        digest.update(name.encode() + b"\0" + data + b"\0")
    cache = toolchain.cache_dir().resolve()
    build = cache / f"csharp-{digest.hexdigest()}"
    current = build / "current"
    if current.is_file():
        dll = build / current.read_text(encoding="utf-8") / "release" / ASSEMBLY
        if dll.is_file():
            return dll

    build.mkdir(exist_ok=True)
    project = Path(tempfile.mkdtemp(prefix="build-", dir=build))
    try:
        for name, data in sources.items():
            if name.endswith(".csproj"):
                data = data.replace(
                    b"<TargetFramework>net8.0</TargetFramework>",
                    f"<TargetFramework>{framework}</TargetFramework>".encode(),
                )
            (project / name).write_bytes(data)
        output = project / "release"
        print("csharp: building the Roslyn extractor", file=sys.stderr)
        toolchain.run([dotnet, "build", "-c", "Release", "-o", str(output)], cwd=project)
        dll = output / ASSEMBLY
        if not dll.is_file():
            raise toolchain.ExtractorFailed(f"dotnet build did not produce {ASSEMBLY}")
        ready = project / "ready"
        ready.write_text(project.name, encoding="utf-8")
    except BaseException:
        shutil.rmtree(project, ignore_errors=True)
        raise
    ready.replace(current)
    return dll


def extract(root: Path, files: list[SourceFile]) -> dict:
    dotnet = toolchain.require("dotnet")
    dll = extractor_dll(dotnet)
    request = json.dumps({"root": str(root.resolve()), "files": [source.path for source in files]})
    return json.loads(toolchain.run([dotnet, str(dll)], stdin=request))
