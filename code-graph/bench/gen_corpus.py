#!/usr/bin/env python3
"""Generate a deterministic synthetic corpus like codegraph-go's benchmark.

Usage: gen_corpus.py <out-dir> [file-count]
"""
import os
import sys


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def main():
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    out = sys.argv[1]
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 120000
    os.makedirs(out, exist_ok=True)
    go_count = max(1, int(count * 0.85))
    py_count = int(count * 0.10)
    js_count = max(0, count - go_count - py_count)
    write(os.path.join(out, "go.mod"), "module corpus.local\n\ngo 1.21\n")

    pkg_idx = 0
    file_idx = 0
    for i in range(go_count):
        if file_idx == 25:
            file_idx = 0
            pkg_idx += 1
        pkg = f"pkg{pkg_idx:04d}"
        fn = f"Fn{pkg_idx:04d}_{file_idx:04d}"
        if file_idx == 0 and pkg_idx == 0:
            body = f"package {pkg}\n\nfunc {fn}() int {{\n\treturn {i}\n}}\n"
        elif file_idx == 0:
            prev_pkg = f"pkg{pkg_idx - 1:04d}"
            prev_fn = f"Fn{pkg_idx - 1:04d}_0024"
            body = (
                f"package {pkg}\n\nimport \"corpus.local/{prev_pkg}\"\n\n"
                f"func {fn}() int {{\n\treturn {prev_pkg}.{prev_fn}() + {i}\n}}\n"
            )
        else:
            prev_fn = f"Fn{pkg_idx:04d}_{file_idx - 1:04d}"
            body = (
                f"package {pkg}\n\n"
                f"func {fn}() int {{\n\treturn {prev_fn}() + {i}\n}}\n"
            )
        write(os.path.join(out, "pkg", pkg, f"file{file_idx:04d}.go"), body)
        file_idx += 1

    mod_idx = 0
    file_idx = 0
    for i in range(py_count):
        if file_idx == 20:
            file_idx = 0
            mod_idx += 1
        fn = f"fn_{mod_idx:04d}_{file_idx:04d}"
        body = f'"""Generated corpus module mod{mod_idx:04d}."""\n\ndef {fn}():\n    return {i}\n'
        write(os.path.join(out, "py", f"mod{mod_idx:04d}", f"file{file_idx:04d}.py"), body)
        file_idx += 1

    mod_idx = 0
    file_idx = 0
    for i in range(js_count):
        if file_idx == 20:
            file_idx = 0
            mod_idx += 1
        fn = f"fn{mod_idx:04d}_{file_idx:04d}"
        body = (
            f"// Generated corpus module mod{mod_idx:04d}.\n\n"
            f"function {fn}() {{\n  return {i};\n}}\n\n"
            f"module.exports = {{ {fn} }};\n"
        )
        write(os.path.join(out, "js", f"mod{mod_idx:04d}", f"file{file_idx:04d}.js"), body)
        file_idx += 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
