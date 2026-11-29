#!/usr/bin/env node
// Syntax gate for the shipped tree: runs `node --check` on every tracked .js/.cjs/.mjs file.
// The public repository is runtime-only (unit suites are not published), so this plus the
// fresh-clone gate is what CI can honestly run from a clone. Exit 1 lists every failing file.
"use strict";
const { execFileSync, execFile } = require("node:child_process");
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
    if (failed.length) {
        console.error(failed.join("\n\n"));
        console.error(`\ncheck-syntax: ${failed.length} of ${files.length} files failed.`);
        process.exit(1);
    }
    console.log(`check-syntax: ${files.length} files OK.`);
});
