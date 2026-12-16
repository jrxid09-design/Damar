#!/usr/bin/env node

/**
 * Membangun UiaHelper.exe (jembatan UI Automation untuk computer-use) dari
 * sumbernya di repo, apps/desktop/src/core-host/uia-helper/UiaHelper.cs,
 * dengan csc milik .NET Framework 4.x yang ikut Windows (tanpa SDK, tanpa
 * unduhan). Hasilnya ditulis di samping sumbernya, lokasi yang dicari
 * desktop-broker.py, dan tidak ter-track (apps/desktop/.gitignore: *.exe).
 *
 * Dipanggil oleh scripts/setup-cli.js; bisa diulang kapan pun lewat
 * `npm run setup:uia`. Idempoten: biner yang lebih baru dari sumbernya
 * tidak dibangun ulang kecuali diberi --force.
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const DIR = path.join(__dirname, "..", "apps", "desktop", "src", "core-host", "uia-helper");
const SOURCE = path.join(DIR, "UiaHelper.cs");
const OUTPUT = path.join(DIR, "UiaHelper.exe");

function buildUiaHelper({ force = false } = {}) {
    if (process.platform !== "win32") return { status: "SKIPPED", detail: "hanya Windows" };
    if (!fs.existsSync(SOURCE)) return { status: "MISSING", detail: `sumber tidak ada: ${SOURCE}` };
    if (!force && fs.existsSync(OUTPUT) && fs.statSync(OUTPUT).mtimeMs >= fs.statSync(SOURCE).mtimeMs)
        return { status: "OK", detail: "sudah terbangun dan lebih baru dari sumbernya", output: OUTPUT };
    const fx = path.join(process.env.WINDIR || process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
    const csc = path.join(fx, "csc.exe");
    if (!fs.existsSync(csc)) return { status: "MISSING", detail: `csc .NET Framework 4.x tidak ditemukan di ${csc}` };
    // Sama persis dengan perintah build di kepala UiaHelper.cs.
    const r = spawnSync(csc, ["/nologo", `/out:${OUTPUT}`, `/lib:${path.join(fx, "WPF")}`,
        "/r:UIAutomationClient.dll", "/r:UIAutomationTypes.dll", "/r:WindowsBase.dll", "/r:System.Web.Extensions.dll", SOURCE],
        { encoding: "utf8", windowsHide: true });
    if (r.status !== 0 || !fs.existsSync(OUTPUT))
        return { status: "FAILED", detail: ((r.stdout || "") + (r.stderr || "") || String(r.error?.message || "csc gagal")).trim().slice(0, 400) };
    return { status: "OK", detail: "dibangun dari UiaHelper.cs", output: OUTPUT };
}

module.exports = { buildUiaHelper, UIA_HELPER_EXE: OUTPUT };

if (require.main === module) {
    const result = buildUiaHelper({ force: process.argv.includes("--force") });
    console.log(`setup:uia [${result.status}] ${result.detail}${result.output ? ` -> ${result.output}` : ""}`);
    process.exit(result.status === "OK" || result.status === "SKIPPED" ? 0 : 1);
}
