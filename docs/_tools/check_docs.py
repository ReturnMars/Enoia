#!/usr/bin/env python3
"""Check repository Markdown links, machine-local paths, and doc metadata without dependencies or network access."""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import date
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
EXCLUDED = ("docs/external/",)
INCLUDED_EXTERNAL = {"docs/external/README.md"}
SKIP_DIRS = {".git", "node_modules", "storage", "dist", "target", ".next", "__pycache__"}
STALE_DAYS = 90
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
LOCAL_ABS_PATH = re.compile(r"(?:file://)?(?:/Users/|/home/)[A-Za-z0-9._-]+")
STATUSES = {
    "docs/decisions/": {"accepted", "superseded", "rejected"},
    "docs/proposals/": {"discussing", "accepted", "rejected"},
}
UNMANAGED = ("docs/_tools/", "docs/external/", "docs/records/")


def front_matter(text: str) -> dict[str, str] | None:
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---\n", 4)
    if end < 0:
        return None
    result = {}
    for line in text[4:end].splitlines():
        key, sep, value = line.partition(":")
        if sep:
            result[key.strip()] = value.split("#", 1)[0].strip()
    return result


def metadata_issues(name: str, text: str, today: date) -> tuple[list[str], list[str]]:
    """Return (errors, warnings) for one docs/ Markdown file, per docs/maintenance.md."""
    errors: list[str] = []
    warnings: list[str] = []
    file_name = name.rsplit("/", 1)[-1]
    meta = front_matter(text)
    for prefix, allowed in STATUSES.items():
        if name.startswith(prefix) and file_name != "README.md" and name.count("/") == 2:
            pattern = r"^\d{4}-.+\.md$" if prefix == "docs/decisions/" else r"^\d{4}-\d{2}-\d{2}-.+\.md$"
            if not re.match(pattern, file_name):
                errors.append("文件名不符合规则")
            if meta is None or meta.get("status") not in allowed:
                errors.append(f"文件头缺少 status（{' / '.join(sorted(allowed))}）")
            if meta is None or not DATE.match(meta.get("date", "")):
                errors.append("文件头缺少 date（YYYY-MM-DD）")
            if meta and meta.get("status") == "superseded" and not meta.get("superseded_by"):
                errors.append("已取代的决定缺少 superseded_by")
            return errors, warnings
    is_index = name.count("/") == 2 and file_name == "README.md"
    if name.startswith("docs/records/") and name.count("/") == 2 and not is_index:
        if not re.match(r"^\d{4}-\d{2}-\d{2}-.+\.md$", file_name):
            errors.append("记录文件名应以 YYYY-MM-DD- 开头")
        if "时间点记录：" not in text[:400]:
            errors.append("记录文件开头缺少「时间点记录：」冻结提示")
        return errors, warnings
    if name.startswith(UNMANAGED) and not (is_index and not name.startswith("docs/_tools/")):
        return errors, warnings
    verified = (meta or {}).get("verified", "")
    if not DATE.match(verified):
        errors.append("现行文档缺少 verified 文件头（YYYY-MM-DD）")
    elif (today - date.fromisoformat(verified)).days > STALE_DAYS:
        warnings.append(f"超过 {STALE_DAYS} 天未核验（verified {verified}）")
    return errors, warnings


def prose(text: str) -> str:
    """Remove fenced code and comments, retaining line numbers."""
    text = re.sub(r"<!--.*?-->", lambda m: "\n" * m[0].count("\n"), text, flags=re.S)
    result = []
    fence = None
    for line in text.splitlines():
        marker = re.match(r"^\s{0,3}(`{3,}|~{3,})", line)
        if marker:
            token = marker[1]
            if fence is None:
                fence = token
            elif token[0] == fence[0] and len(token) >= len(fence):
                fence = None
            result.append("")
        else:
            result.append("" if fence else line)
    return "\n".join(result)


def local_path_issues(text: str) -> list[tuple[int, str]]:
    """Catch machine-local /Users/<name> or /home/<name> paths in prose and code blocks."""
    hits: list[tuple[int, str]] = []
    for number, line in enumerate(text.splitlines(), 1):
        for match in LOCAL_ABS_PATH.finditer(line):
            hits.append((number, match.group(0)))
    return hits


def slug(title: str) -> str:
    title = re.sub(r"<[^>]+>", "", title)
    title = re.sub(r"\[([^]]+)\]\([^)]*\)", r"\1", title)
    title = title.replace("`", "").strip().lower()
    return re.sub(r"[^\w\-\s]", "", title).replace(" ", "-")


def anchors(text: str) -> set[str]:
    text = prose(text)
    result = set(re.findall(r'<a\s+(?:id|name)=["\']([^"\']+)', text, re.I))
    used: Counter[str] = Counter()
    lines = text.splitlines()
    for i, line in enumerate(lines):
        heading = re.match(r"^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$", line)
        title = heading[1] if heading else None
        if title is None and i + 1 < len(lines) and re.match(r"^ {0,3}(=+|-+)\s*$", lines[i + 1]) and line.strip():
            title = line
        if title is not None:
            key = slug(title)
            suffix = f"-{used[key]}" if used[key] else ""
            result.add(key + suffix)
            used[key] += 1
    return result


def destination(value: str) -> str:
    value = value.strip()
    if value.startswith("<") and ">" in value:
        return value[1:value.index(">")]
    return re.split(r'\s+["\']', value, maxsplit=1)[0].strip()


def links(text: str):
    text = prose(text)
    definitions = {}
    for number, line in enumerate(text.splitlines(), 1):
        match = re.match(r"^\s{0,3}\[([^]]+)\]:\s*(.+)$", line)
        if match:
            definitions[match[1].strip().lower()] = destination(match[2])
    for number, line in enumerate(text.splitlines(), 1):
        line = re.sub(r"`+[^`]*`+", "", line)
        if re.match(r"^\s{0,3}\[[^]]+\]:", line):
            match = re.match(r"^\s{0,3}\[[^]]+\]:\s*(.+)$", line)
            if match:
                yield number, destination(match[1])
            continue
        for match in re.finditer(r"\]\(", line):
            start = match.end()
            depth = 1
            end = start
            while end < len(line) and depth:
                char = line[end]
                if end == 0 or line[end - 1] != "\\":
                    depth += (char == "(") - (char == ")")
                end += 1
            if depth == 0:
                yield number, destination(line[start:end - 1])
        for match in re.finditer(r"\[([^]\n]+)\]\[([^]\n]*)\]", line):
            key = (match[2] or match[1]).strip().lower()
            yield number, definitions.get(key, "missing-reference:" + key)


def problem(source: Path, target: str, anchor_cache: dict) -> str | None:
    if target.startswith("missing-reference:"):
        return "未定义引用 " + target.split(":", 1)[1]
    parsed = urlsplit(target)
    if parsed.scheme == "file" or target.startswith(("/Users/", "/home/")):
        return "依赖外部机器绝对路径，请改为仓库相对链接或明确标注历史路径"
    if parsed.scheme or parsed.netloc:
        return None
    path = unquote(parsed.path)
    resolved = ((ROOT / path.lstrip("/")) if path.startswith("/") else (source.parent / path if path else source)).resolve()
    if not resolved.is_relative_to(ROOT):
        return "链接离开仓库边界"
    if not resolved.exists():
        return "目标不存在"
    fragment = unquote(parsed.fragment)
    if fragment and resolved.suffix.lower() == ".md":
        if resolved not in anchor_cache:
            anchor_cache[resolved] = anchors(resolved.read_text(encoding="utf-8"))
        if fragment not in anchor_cache[resolved]:
            return "Markdown 锚点不存在"
    return None


def discover_markdown_files() -> list[Path]:
    """Use git ls-files when inside a Git repo; fall back to filesystem walk otherwise."""
    names: list[str] = []
    if (ROOT / ".git").exists():
        try:
            output = subprocess.check_output(
                ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
                cwd=ROOT,
            )
            names = sorted(set(output.decode().split("\0")))
        except subprocess.SubprocessError:
            names = []
    if not names:
        for path in sorted(ROOT.rglob("*.md")):
            rel = path.relative_to(ROOT)
            if any(part in SKIP_DIRS for part in rel.parts):
                continue
            names.append(rel.as_posix())
    return [
        ROOT / n
        for n in names
        if n.endswith(".md")
        and (not n.startswith(EXCLUDED) or n in INCLUDED_EXTERNAL)
        and (n in {"README.md", "AGENTS.md", "CHANGELOG.md", "kaneo/README.md", "nocobase/README.md"} or n.startswith("docs/"))
        and (ROOT / n).is_file()
    ]


def self_test() -> None:
    assert anchors("# 标题 A\n# 标题 A\n```\n# hidden\n```\n<a id=\"explicit\"></a>") == {"标题-a", "标题-a-1", "explicit"}
    assert list(links("[x](path_(a).md#标题)\n[x][ref]\n[ref]: <has space.md>\n```\n[x](missing.md)\n```")) == [
        (1, "path_(a).md#标题"),
        (2, "has space.md"),
        (3, "has space.md"),
    ]
    assert list(links("[x][unknown]")) == [(1, "missing-reference:unknown")]
    assert local_path_issues("ok ~/.local/bin/codex\n```bash\ncd /Users/alice/repo\n```\n/home/bob/x\n") == [
        (3, "/Users/alice"),
        (5, "/home/bob"),
    ]
    with tempfile.TemporaryDirectory(dir=ROOT / "docs") as folder:
        p = Path(folder) / "sample.md"
        p.write_text("# 存在\n", encoding="utf-8")
        assert problem(p, "#存在", {}) is None
        assert problem(p, "#缺失", {}) == "Markdown 锚点不存在"
        assert problem(p, "absent.md", {}) == "目标不存在"
        assert problem(p, "https://example.com/x", {}) is None
        assert problem(p, "file:///Users/example/no.md", {}) is not None
    today = date(2026, 12, 5)
    living = "---\nverified: 2026-12-05\n---\n# x\n"
    assert metadata_issues("docs/architecture/a.md", living, today) == ([], [])
    assert metadata_issues("docs/architecture/a.md", "# x\n", today)[0]
    assert metadata_issues("docs/a.md", "---\nverified: 2026-01-01\n---\n", today)[1]
    decision = "---\nstatus: accepted\ndate: 2026-12-05\n---\n"
    assert metadata_issues("docs/decisions/0001-x.md", decision, today) == ([], [])
    assert metadata_issues("docs/decisions/x.md", decision, today)[0]
    assert metadata_issues("docs/decisions/0002-x.md", "---\nstatus: superseded\ndate: 2026-12-05\n---\n", today)[0]
    assert metadata_issues("docs/proposals/2026-12-05-x.md", "---\nstatus: discussing\ndate: 2026-12-05\n---\n", today) == ([], [])
    assert metadata_issues("docs/records/2026-12-04-x.md", "> 时间点记录：冻结。\n# x\n", today) == ([], [])
    assert metadata_issues("docs/records/2026-12-04-x.md", "# x\n", today)[0]
    assert metadata_issues("docs/records/x.md", "> 时间点记录：冻结。\n# x\n", today)[0]
    print("Self-test passed: paths, local-abs-paths, anchors, duplicates, references, code fences, doc metadata.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return 0
    files = discover_markdown_files()
    errors = []
    warnings = []
    cache = {}
    checked = 0
    today = date.today()
    for p in files:
        text = p.read_text(encoding="utf-8")
        name = p.relative_to(ROOT).as_posix()
        for line, target in links(text):
            checked += 1
            issue = problem(p, target, cache)
            if issue:
                errors.append(f"{name}:{line}: {issue}: {target}")
        if not name.startswith("docs/records/"):
            for line, hit in local_path_issues(text):
                errors.append(f"{name}:{line}: 正文或代码块包含本机绝对路径，请改为相对路径或 ~/: {hit}")
        if name.startswith("docs/"):
            meta_errors, meta_warnings = metadata_issues(name, text, today)
            errors += [f"{name}: {issue}" for issue in meta_errors]
            warnings += [f"{name}: {issue}" for issue in meta_warnings]
    for error in errors:
        print(error)
    for warning in warnings:
        print("提醒 " + warning)
    mode = "git" if (ROOT / ".git").exists() else "filesystem-walk"
    print(f"Checked {len(files)} Markdown files ({mode}), {checked} links; {len(errors)} errors, {len(warnings)} warnings.")
    print("Scope: root entry docs, docs/ (external originals excluded), local eval READMEs. Rules: docs/maintenance.md.")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
