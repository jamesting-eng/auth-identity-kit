#!/usr/bin/env python3
"""Lightweight checker for common login-gate traps.

Usage: python check_auth_gate.py <target-project-dir>
       python check_auth_gate.py --self-test

Pure stdlib, pure ASCII. Scans text source files for four trap families and
prints PASS/FAIL with file:line references. Exit code 0 when all checks pass,
1 when any hit is found, 2 on bad usage. --self-test runs built-in fixtures.

The heuristics are deliberately rough: a hit is a place to look, not a proof.

English source copy.
"""
import re
import sys
from pathlib import Path

SCAN_SUFFIXES = {".ts", ".tsx", ".js", ".jsx"}
SKIP_DIRS = {"node_modules", ".git", "dist", "build", "__pycache__", "coverage"}

VERIFY_OTP = re.compile(r"\bverifyOtp\s*\(")
SESSION_HINT = re.compile(r"\b(getSession|getUser|isAuthenticated|currentUser|session)\b")
LOGIN_CONTEXT_FILE = re.compile(r"(rebind|profile|account|security|settings|bind)", re.I)

MARKER_NAME = re.compile(
    r"(peekAccountShapeFlag|accountShapeFlag|shapeFlag|acctShape|shapeMarker|completionFlag|profileFlag)",
    re.I,
)
LOCALSTORAGE_READ = re.compile(r"localStorage\.getItem\s*\(\s*['\"]([^'\"]+)['\"]")
RENDER_GATE = re.compile(
    r"(if\s*\(\s*\w*(flag|shape|marker)\w*\s*\)"
    r"|\w*(flag|shape|marker)\w*\s*&&"
    r"|&&\s*\w*(flag|shape|marker)\w*"
    r"|\?\s*\w*(flag|shape|marker)\w*)",
    re.I,
)

RESET_DONE = re.compile(r"\b(resetDone|successDone|doneReset)\b")
# Only flow-state subtitles (an action still required) count. A completed-state
# sentence such as "Password reset successful. You can now sign in..." is the
# correct terminal copy, so successful/done/complete must NOT match.
FLOW_SUBTITLE = re.compile(
    r"(verify.{0,24}(first|identity).{0,24}(before|then|set|password)"
    r"|first.{0,24}verify.{0,24}(then|before)"
    r"|reset.{0,24}code.{0,24}(before|first|then))",
    re.I,
)

TESTID_USE = re.compile(
    r"(?:getByTestId|queryByTestId|findByTestId|getAllByTestId)\s*\(\s*['\"]([^'\"]+)['\"]"
)
TESTID_DEF = re.compile(r"data-testid\s*=\s*['\"]([^'\"]+)['\"]")


def iter_text_files(root: Path):
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        if any(part in SKIP_DIRS for part in p.relative_to(root).parts):
            continue
        if p.suffix.lower() not in SCAN_SUFFIXES:
            continue
        try:
            yield p, p.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue


def check_verify_otp(files):
    """Flag verifyOtp calls that sit near session reads or in logged-in contexts."""
    hits = []
    for path, text in files:
        lines = text.splitlines()
        for i, line in enumerate(lines):
            if not VERIFY_OTP.search(line):
                continue
            context = "\n".join(lines[max(0, i - 12):i + 13])
            if SESSION_HINT.search(context) or LOGIN_CONTEXT_FILE.search(path.name):
                hits.append((path, i + 1, "verifyOtp near a logged-in session context (manual review)"))
    return hits


def check_localstorage_marker(files):
    """Flag a marker read from localStorage that is also used as a render gate."""
    hits = []
    for path, text in files:
        lines = text.splitlines()
        reads = []
        for i, line in enumerate(lines):
            m = LOCALSTORAGE_READ.search(line)
            if m and MARKER_NAME.search(m.group(1)):
                reads.append((i + 1, m.group(1)))
        if not reads:
            continue
        gates = [i + 1 for i, line in enumerate(lines) if RENDER_GATE.search(line)]
        for line_no, name in reads:
            if gates:
                hits.append((path, line_no,
                             "localStorage marker '" + name + "' gates rendering at line "
                             + str(gates[0])))
    return hits


def check_terminal_collision(files):
    """Flag a file holding both a terminal success flag and a flow-state subtitle."""
    hits = []
    for path, text in files:
        if not RESET_DONE.search(text):
            continue
        for i, line in enumerate(text.splitlines()):
            if FLOW_SUBTITLE.search(line):
                hits.append((path, i + 1,
                             "terminal success state coexists with a flow-state subtitle"))
                break
    return hits


def check_zombie_tests(files):
    """Flag testids referenced in a test file but absent from its sibling component."""
    by_path = {path: text for path, text in files}
    hits = []
    for path, text in by_path.items():
        if ".test." not in path.name and ".spec." not in path.name:
            continue
        component_name = re.sub(r"\.(test|spec)(?=\.[^.]+$)", "", path.name)
        component = path.with_name(component_name)
        if component not in by_path:
            continue
        defined = set(TESTID_DEF.findall(by_path[component]))
        if not defined:
            continue
        for i, line in enumerate(text.splitlines()):
            for m in TESTID_USE.finditer(line):
                tid = m.group(1)
                if tid not in defined:
                    hits.append((path, i + 1,
                                 "testid '" + tid + "' not found in " + component.name))
    return hits


def report(label, hits):
    if hits:
        print("FAIL " + label + ": " + str(len(hits)) + " hit(s)")
        for path, line_no, detail in hits:
            print("  " + str(path) + ":" + str(line_no) + ": " + detail)
    else:
        print("PASS " + label)


def main(argv):
    if len(argv) != 2:
        print("Usage: python check_auth_gate.py <target-project-dir>")
        return 2
    root = Path(argv[1])
    if not root.is_dir():
        print("Not a directory: " + str(root))
        return 2
    files = list(iter_text_files(root))
    print("Scanning " + str(len(files)) + " source file(s) under " + str(root))
    checks = (
        ("verifyOtp-in-session", check_verify_otp(files)),
        ("localStorage-only-gate", check_localstorage_marker(files)),
        ("terminal-state-collision", check_terminal_collision(files)),
        ("zombie-tests", check_zombie_tests(files)),
    )
    for label, hits in checks:
        report(label, hits)
    total = sum(len(hits) for _, hits in checks)
    print(("FAIL" if total else "PASS") + " total: " + str(total) + " hit(s)")
    return 1 if total else 0


def selftest() -> int:
    """Built-in fixtures: terminal success copy must pass, flow subtitle must fail."""
    fixtures = (
        (
            "terminal success copy must not be flagged",
            [("ForgotPasswordPage.tsx",
              "const resetDone = true;\n"
              "Password reset successful. You can now sign in with your new password.\n")],
            0,
        ),
        (
            "flow-state subtitle must be flagged",
            [("ForgotPasswordPage.tsx",
              "const resetDone = true;\n"
              "Please verify your identity first before you continue\n")],
            1,
        ),
    )
    failures = 0
    for title, files, expected in fixtures:
        hits = check_terminal_collision(files)
        ok = len(hits) == expected
        print(("PASS " if ok else "FAIL ") + title + " (hits=" + str(len(hits))
              + ", expected=" + str(expected) + ")")
        if not ok:
            failures += 1
    print("selftest " + str(len(fixtures) - failures) + "/" + str(len(fixtures))
          + " cases behaved correctly")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    if "--self-test" in sys.argv or "--selftest" in sys.argv:
        sys.exit(selftest())
    sys.exit(main(sys.argv))
