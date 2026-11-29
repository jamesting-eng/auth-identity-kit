#!/usr/bin/env python3
"""Build a SkillHub-ready zip package for auth-identity-kit and run five release gates.

Usage:  python package.py [--verbose]
        python package.py --self-test   # drive every gate red on purpose

What it does:
  1. Runs five gates (see validate()) before touching the zip.
  2. Zips all files under dist/auth-identity-kit/ with a `auth-identity-kit/` prefix,
     excluding repo and runtime artifacts.
  3. Re-opens the zip it just wrote and checks every member against dist/ byte
     for byte -- an [OK] printed before that check would only describe the writer.
  4. Writes dist/auth-identity-kit-<version>.zip and prints the manifest.

The repo root holds the ENGLISH GitHub source; dist/auth-identity-kit/ holds the
CHINESE SkillHub copy. This builder packages the dist copy.

Gate 1 needs pyyaml. A missing parser is a hard stop, never a reason to skip.
Run from the package root.
"""
import re
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PKG_NAME = "auth-identity-kit"
VERSION = "1.0.0"
DIST_SRC = ROOT / "dist" / PKG_NAME

# Every published frontmatter field is checked against its OWN expected type.
# A whole-block test ("all list items are strings") says nothing about scalars.
FIELD_TYPES = (
    ("name", str),
    ("slug", str),
    ("displayName", str),
    ("version", str),
    ("summary", str),
    ("description", str),
    ("license", str),
    ("read_when", list),
    ("tags", list),
)

DECISION_RE = re.compile(r"^###\s+D([1-8])\b", re.M)
EXPECTED_DECISIONS = {str(i) for i in range(1, 9)}
EXCLUDE_NAMES = {
    ".git", ".github", "dist", "__pycache__", "node_modules",
    "package.py",  # build tool itself, not part of the skill
}
EXCLUDE_SUFFIXES = {".log", ".pid", ".pyc", ".zip", ".bak"}

# Redaction tokens. The two CJK entries are written as unicode escapes so this
# builder stays pure ASCII; Chinese content belongs in the md files.
# Platform names (WorkBuddy / EdgeOne / Tencent Cloud / tencent-ai) are
# intentionally NOT tokens: the portability boundary must name them explicitly.
# Machine paths such as D:/WorkBuddy remain forbidden.
FORBIDDEN = (
    "Orbit Ops",
    "\u661f\u8f68\u8fd0\u8425\u53f0",
    "orbitops",
    "62588" + "5449",
    "173663" + "92832",
    "195999" + "01193",
    "33705" + "37681",
    "wbapp_" + "JHN5RhV6EMzncVpeIbG66B",
    "wbp" + "k_",
    "C:\\Users\\" + "62588",
    "D:/WorkBuddy",
    "\u771f\u5b9e\u4eba\u540d",
)
INTERNAL_NAMES = {"REDACTION_MAP.md"}
LEGAL_SUBDIR = ("src", "features", "legal")


def _frontmatter_from_text(text: str) -> str:
    assert text.startswith("---"), "must start with YAML frontmatter"
    parts = text.split("---", 2)
    assert len(parts) >= 3, "frontmatter is not closed by a second ---"
    return parts[1]


def _frontmatter(path: Path) -> str:
    return _frontmatter_from_text(path.read_text(encoding="utf-8"))


def _blame_line(fm_text: str, exc: Exception) -> str:
    """Name the field on the line the parser choked on, when it can be found."""
    mark = getattr(exc, "problem_mark", None)
    if mark is None:
        return ""
    lines = fm_text.splitlines()
    if not 0 <= mark.line < len(lines):
        return ""
    line = lines[mark.line]
    field = line.split(":", 1)[0].strip() if ":" in line else ""
    return f" -- the offending line declares the field '{field}'" if field else ""


def _require_field_types(label: str, fm: dict) -> None:
    """Assert each frontmatter field's own type, by name."""
    for field, expected in FIELD_TYPES:
        if field not in fm:
            raise AssertionError(
                f"GATE1 FAIL: {field} is missing entirely -- file: {label}/SKILL.md"
            )
        value = fm[field]
        if not isinstance(value, expected):
            raise AssertionError(
                f"GATE1 FAIL: {field} must be {expected.__name__}, "
                f"got {type(value).__name__} -- file: {label}/SKILL.md"
            )
        if expected is list:
            bad = [v for v in value if not isinstance(v, str)]
            if bad:
                raise AssertionError(
                    f"GATE1 FAIL: every {field} item must be str, got "
                    f"{type(bad[0]).__name__} {bad[0]!r} "
                    f"-- file: {label}/SKILL.md"
                )
            dupes = sorted({v for v in value if value.count(v) > 1})
            if dupes:
                raise AssertionError(
                    f"GATE1 FAIL: {field} has duplicate items {dupes[:3]} "
                    f"-- file: {label}/SKILL.md"
                )


def _gate1(label: str, fm_text: str) -> dict:
    """Parse one frontmatter block with a real YAML parser and type-check it."""
    try:
        import yaml
    except ImportError as exc:
        raise AssertionError(
            "GATE1 FAIL: pyyaml is required for the frontmatter gate -- an unavailable "
            "parser is a hard stop, never a reason to skip. Set PYTHONPATH to the "
            "directory that holds it and rerun."
        ) from exc
    try:
        fm = yaml.safe_load(fm_text)
    except Exception as exc:
        raise AssertionError(
            f"GATE1 FAIL: {label}/SKILL.md frontmatter does not parse: "
            f"{str(exc).splitlines()[0]}{_blame_line(fm_text, exc)} "
            f"-- file: {label}/SKILL.md"
        ) from exc
    if not isinstance(fm, dict):
        raise AssertionError(
            f"GATE1 FAIL: frontmatter must be a mapping, got {type(fm).__name__} "
            f"-- file: {label}/SKILL.md"
        )
    _require_field_types(label, fm)
    return fm


def _gate2(root_fm: dict, dist_fm: dict) -> None:
    """The two copies enumerate the same NUMBER of triggers and tags.

    Only the count is checkable mechanically: the entries are translated, so an
    index-by-index string comparison is impossible by design. Same index meaning
    the same scenario is maintained by hand from one authoritative table.
    """
    for key in ("read_when", "tags"):
        a = root_fm.get(key) or []
        b = dist_fm.get(key) or []
        assert len(a) == len(b), (
            f"GATE2 FAIL: '{key}' count differs: root={len(a)} dist={len(b)} -- "
            "rebuilding both lists from the same table is the only way to keep "
            "index N meaning the same thing on both sides"
        )


def _manifest_version(path: Path) -> str:
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("version:"):
            return line.split(":", 1)[1].strip().strip('"').strip("'")
    return "<missing>"


def _gate3(declared: dict) -> None:
    """One version in five places (the builder constant counts)."""
    mismatch = {k: v for k, v in declared.items() if v != VERSION}
    assert not mismatch, (
        f"GATE3 FAIL: version disagreement (expected {VERSION}): {mismatch}"
    )


def _gate4(root_text: str, dist_text: str) -> None:
    """Both copies must carry the full D1-D8 decision set."""
    for label, text in (("root", root_text), ("dist", dist_text)):
        ids = set(DECISION_RE.findall(text))
        missing = ["D" + d for d in sorted(EXPECTED_DECISIONS - ids)]
        extra = ["D" + d for d in sorted(ids - EXPECTED_DECISIONS)]
        assert not missing and not extra, (
            f"GATE4 FAIL: {label}/SKILL.md decision ids mismatch -- "
            f"missing={missing} extra={extra}"
        )


def _forbidden_hits(text: str) -> list:
    return [tok for tok in FORBIDDEN if tok in text]


def _assert_clean_text(text: str, label: str) -> None:
    hits = _forbidden_hits(text)
    assert not hits, f"GATE5 FAIL: forbidden token(s) {hits} in {label}"


def _assert_no_internal_names(names: list) -> None:
    bad = sorted(n for n in names if n in INTERNAL_NAMES)
    assert not bad, f"GATE5 FAIL: internal working file(s) in release package: {bad}"


def _assert_no_non_gate_dir(base: Path) -> None:
    """Only login-gate source belongs in the package; the legal renderer does not."""
    p = base.joinpath(*LEGAL_SUBDIR)
    assert not p.is_dir(), (
        "GATE5 FAIL: non-login-gate directory src/features/legal/ in release "
        "package: " + str(p)
    )


def _gate5(files: list) -> None:
    """Redaction self-check on the release package, not on the working tree."""
    for path in files:
        rel = path.relative_to(DIST_SRC).as_posix()
        _assert_clean_text(path.read_text(encoding="utf-8", errors="ignore"), rel)
    _assert_no_internal_names([p.name for p in files])
    _assert_no_non_gate_dir(DIST_SRC)


def collect_files() -> list:
    files = []
    for p in sorted(DIST_SRC.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(DIST_SRC)
        if any(part in EXCLUDE_NAMES for part in rel.parts):
            continue
        if p.suffix.lower() in EXCLUDE_SUFFIXES:
            continue
        files.append(p)
    return files


def validate() -> None:
    """Five gates. Each one exists because a release went out without it."""
    root_skill = ROOT / "SKILL.md"
    root_manifest = ROOT / "manifest.yaml"
    dist_skill = DIST_SRC / "SKILL.md"
    dist_manifest = DIST_SRC / "manifest.yaml"
    for p in (root_skill, root_manifest, dist_skill, dist_manifest):
        assert p.exists(), f"{p.relative_to(ROOT)} missing (run from the package root)"

    # Gate 1: real YAML parse, every field typed by name, every list item a
    # unique string.
    parsed = {}
    for label, path in (("root", root_skill), ("dist", dist_skill)):
        parsed[label] = _gate1(label, _frontmatter(path))

    # Gate 2: Chinese/English list counts.
    _gate2(parsed["root"], parsed["dist"])

    # Gate 3: one version in five places.
    declared = {
        "root/SKILL.md": str(parsed["root"]["version"]),
        "root/manifest.yaml": _manifest_version(root_manifest),
        "dist/SKILL.md": str(parsed["dist"]["version"]),
        "dist/manifest.yaml": _manifest_version(dist_manifest),
        "package.py VERSION": VERSION,
    }
    _gate3(declared)

    # Gate 4: both copies carry D1-D8.
    root_text = root_skill.read_text(encoding="utf-8")
    dist_text = dist_skill.read_text(encoding="utf-8")
    _gate4(root_text, dist_text)

    # Gate 5: no redaction tokens and no internal working files in the package.
    _gate5(collect_files())


VALID_FM = """---
name: demo
slug: demo
displayName: Demo
version: "1.0.0"
description: a demo frontmatter
summary: a plain one-line summary
license: PolyForm-Noncommercial-1.0
read_when:
  - 'one'
tags:
  - 'demo'
---
"""


def _all_decisions(marker: str) -> str:
    return "".join(f"### D{i} {marker}\n" for i in range(1, 9))


def _temp_base(with_legal_dir: bool) -> Path:
    base = Path(tempfile.mkdtemp(prefix="gate5-"))
    if with_legal_dir:
        base.joinpath(*LEGAL_SUBDIR).mkdir(parents=True)
    return base


# Each case is (title, callable, expected substrings). expected=None means the
# callable must NOT raise. Each gate is deliberately driven red at least once:
# a gate nobody has ever watched fail is a gate nobody has tested.
SELFTEST_CASES = (
    (
        "gate1 control: a well-formed frontmatter must be accepted",
        lambda: _gate1("selftest", _frontmatter_from_text(VALID_FM)),
        None,
    ),
    (
        "gate1: a summary that became a mapping must blame summary",
        lambda: _gate1(
            "selftest",
            _frontmatter_from_text(
                VALID_FM.replace(
                    "summary: a plain one-line summary",
                    "summary:\n  Families covered: Windows",
                )
            ),
        ),
        ("GATE1 FAIL", "summary must be str", "got dict"),
    ),
    (
        "gate1: a duplicate tag item must be rejected",
        lambda: _gate1(
            "selftest",
            _frontmatter_from_text(VALID_FM.replace("  - 'demo'", "  - 'demo'\n  - 'demo'")),
        ),
        ("GATE1 FAIL", "tags has duplicate items"),
    ),
    (
        "gate1: a list item that became a mapping must be rejected",
        lambda: _gate1(
            "selftest",
            _frontmatter_from_text(VALID_FM.replace("  - 'demo'", "  - key: value")),
        ),
        ("GATE1 FAIL", "tags item must be str", "got dict"),
    ),
    (
        "gate2: a read_when count mismatch must be rejected",
        lambda: _gate2(
            {"read_when": ["a"], "tags": ["x"]},
            {"read_when": [], "tags": ["x"]},
        ),
        ("GATE2 FAIL", "read_when", "count differs"),
    ),
    (
        "gate3: a version disagreement must be rejected",
        lambda: _gate3({"root/SKILL.md": VERSION, "package.py VERSION": "9.9.9"}),
        ("GATE3 FAIL", "version disagreement"),
    ),
    (
        "gate4: a missing D8 in the dist copy must be rejected",
        lambda: _gate4(_all_decisions("x"), _all_decisions("y").replace("### D8 ", "### D9 ")),
        ("GATE4 FAIL", "dist", "D8"),
    ),
    (
        "gate4 control: both copies with D1-D8 must be accepted",
        lambda: _gate4(_all_decisions("x"), _all_decisions("y")),
        None,
    ),
    (
        "gate5: a redaction token in a package file must be rejected",
        lambda: _assert_clean_text("this mentions orbitops", "scan"),
        ("GATE5 FAIL", "orbitops"),
    ),
    (
        "gate5 control: platform boundary names must be allowed",
        lambda: _assert_clean_text(
            "Requires WorkBuddy platform on Tencent Cloud EdgeOne", "scan"
        ),
        None,
    ),
    (
        "gate5: the internal working file must be rejected",
        lambda: _assert_no_internal_names(["SKILL.md", "REDACTION_MAP.md"]),
        ("GATE5 FAIL", "REDACTION_MAP.md"),
    ),
    (
        "gate5 control: src/features/legal/ must be absent",
        lambda: _assert_no_non_gate_dir(_temp_base(False)),
        None,
    ),
    (
        "gate5: src/features/legal/ must be rejected when present",
        lambda: _assert_no_non_gate_dir(_temp_base(True)),
        ("GATE5 FAIL", "src/features/legal/"),
    ),
)


def selftest() -> int:
    """Feed the gates inputs that are wrong in specific ways and read the verdicts."""
    failures = 0
    for title, fn, expected in SELFTEST_CASES:
        print(f"[selftest] case: {title}")
        try:
            fn()
        except AssertionError as e:
            message = str(e)
            print(f"           rejected -> {message}")
            if expected is None:
                print("           FAIL: a valid case was rejected")
                failures += 1
            else:
                missing = [t for t in expected if t not in message]
                if missing:
                    print(f"           FAIL: message does not mention {missing}")
                    failures += 1
                else:
                    print("           PASS: names the gate and the offending item")
        else:
            if expected is None:
                print("           PASS: accepted, as it should be")
            else:
                print("           FAIL: the broken case was accepted without a word")
                failures += 1
        print()
    total = len(SELFTEST_CASES)
    print(f"[selftest] {total - failures}/{total} cases behaved correctly")
    return 0 if failures == 0 else 1


def _arcnames(files: list) -> list:
    return [(Path(PKG_NAME) / p.relative_to(DIST_SRC)).as_posix() for p in files]


def verify_package(out_zip: Path, files: list) -> list:
    """Return the defects in the artifact just written; empty means it is sound."""
    if not out_zip.exists():
        return [f"{out_zip.name} was not written"]
    expected = _arcnames(files)
    problems = []
    with zipfile.ZipFile(out_zip) as zf:
        names = zf.namelist()
        missing = sorted(set(expected) - set(names))
        extra = sorted(set(names) - set(expected))
        if missing:
            problems.append(f"missing member(s) {missing}")
        if extra:
            problems.append(f"unexpected member(s) {extra}")
        for path, arc in zip(files, expected):
            if arc in names and zf.read(arc) != path.read_bytes():
                problems.append(f"member does not match its source: {arc}")
    return problems


def main(verbose: bool = False) -> int:
    try:
        validate()
    except AssertionError as e:
        print(f"[FAIL] {e}")
        return 1
    except Exception as e:
        print(f"[FAIL] unexpected error during validation: {type(e).__name__}: {e}")
        return 1

    out_dir = ROOT / "dist"
    out_dir.mkdir(exist_ok=True)
    out_zip = out_dir / f"{PKG_NAME}-{VERSION}.zip"

    files = collect_files()
    arcnames = _arcnames(files)
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for path, arc in zip(files, arcnames):
            zf.write(path, arc)

    problems = verify_package(out_zip, files)
    if problems:
        print(f"[FAIL] package does not match the source: {'; '.join(problems)}")
        return 1

    print(f"[OK] {out_zip}")
    print(f"     {len(files)} files, prefix '{PKG_NAME}/', verified against dist/ byte for byte")
    for arc in arcnames:
        print(f"       - {arc}")

    stale = sorted(z.name for z in out_dir.glob(f"{PKG_NAME}-*.zip") if z.name != out_zip.name)
    if stale:
        print(f"[INFO] dist/ also holds older package(s) {', '.join(stale)} -- sync residue, "
              "not a packaging defect")
        if verbose:
            print("       The package above was verified against dist/ byte for byte, so these")
            print("       are not part of this release. Remove them from the sync client rather")
            print("       than from a shell if they are held open.")
    elif verbose:
        print("[INFO] dist/ holds no older packages")
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    if "--self-test" in args or "--selftest" in args:
        sys.exit(selftest())
    sys.exit(main(verbose="--verbose" in args))
