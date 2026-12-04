#!/usr/bin/env node
// Syntax gate for the shipped tree: runs `node --check` on every tracked .js/.cjs/.mjs file and
// compiles every tracked .py file with Python (compile() only: nothing is executed or written;
// the computer-use broker desktop-broker.py is one of them). The public repository is
// runtime-only (unit suites are not published), so this plus the fresh-clone gate is what CI can
// honestly run from a clone. Exit 1 lists every failing file. Python is required: without it the
// Python half fails loudly instead of being skipped.
"use strict";
const { execFileSync, execFile, spawnSync } = require("node:child_process");
const os = require("node:os");

const files = execFileSync("git", ["ls-files", "-z", "--", "*.js", "*.cjs", "*.mjs"], { encoding: "utf8", maxBuffer: 64 << 20 })
    .split("\0").filter(Boolean);
const failed = [];
let next = 0;
function worker() {
    if (next >= files.length) return Promise.resolve();
    const file = files[next++];
    return new Promise(done => execFile(process.execPath, ["--check", file], (err, _out, stderr) => {
        if (err) failed.push(`${file}\n${String(stderr).trim()}`);
        done();
    })).then(worker);
}
Promise.all(Array.from({ length: Math.max(2, os.cpus().length) }, worker)).then(() => {
    const py = checkPython();
    if (failed.length) {
        console.error(failed.join("\n\n"));
        console.error(`\ncheck-syntax: ${failed.length} file(s) failed (${files.length} JS, ${py.count} Python checked).`);
        process.exit(1);
    }
    console.log(`check-syntax: ${files.length} JS files and ${py.count} Python files OK.`);
});

// Python half: one interpreter compiles every tracked .py (compile() only, no .pyc written).
const PY_CHECK = [
    "import sys",
    "bad = 0",
    "for p in sys.stdin.read().split(chr(0)):",
    "    if not p: continue",
    "    try:",
    "        with open(p, 'rb') as f: compile(f.read(), p, 'exec', dont_inherit=True)",
    "    except Exception as e:",
    "        bad += 1; print(p); print(type(e).__name__ + ': ' + str(e)); print()",
    "sys.exit(1 if bad else 0)",
].join("\n");
function checkPython() {
    const pyFiles = execFileSync("git", ["ls-files", "-z", "--", "*.py"], { encoding: "utf8", maxBuffer: 64 << 20 })
        .split("\0").filter(Boolean);
    if (!pyFiles.length) return { count: 0 };
    const candidates = process.platform === "win32" ? [["python", []], ["py", ["-3"]], ["python3", []]] : [["python3", []], ["python", []]];
    for (const [exe, pre] of candidates) {
        const r = spawnSync(exe, [...pre, "-c", PY_CHECK], { input: pyFiles.join("\0"), encoding: "utf8", maxBuffer: 64 << 20 });
        if (r.error || (r.status !== 0 && r.status !== 1)) continue;
        if (r.status === 1) failed.push(`${String(r.stdout).trim()}${r.stderr ? "\n" + String(r.stderr).trim() : ""}`);
        return { count: pyFiles.length };
    }
    failed.push(`Python 3 not found: ${pyFiles.length} tracked .py file(s) could not be checked.`);
    return { count: 0 };
}
