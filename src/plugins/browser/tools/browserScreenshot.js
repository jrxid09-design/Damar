const fs = require("fs");
const path = require("path");
const {
    sessionNameOf,
    getSession,
    pageAt,
    assertPageAllowed,
    resolveDataDir
} = require("./browserSession");

function isInsidePath(candidate, parent) {

    const rel = path.relative(parent, candidate);

    return rel === ""
        || (!rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));

}

class BrowserScreenshotTool {

    constructor() {

        this.name = "browser_screenshot";

        this.description =
            "Ambil screenshot halaman aktif sesi browser Damar dan " +
            "simpan sebagai berkas PNG. Tanpa parameter path, " +
            "berkas disimpan ke folder browser-output di bawah " +
            "folder data Damar. Path eksplisit harus berakhiran " +
            ".png dan berada di dalam folder data Damar atau folder " +
            "kerja proses. Hasil tool adalah path berkasnya.";

        this.parameters = {
            session: {
                type: "string",
                description: "Nama sesi. Bawaan \"default\"."
            },
            tab: {
                type: "number",
                description: "Indeks tab. Bawaan: tab aktif."
            },
            path: {
                type: "string",
                description: "Path berkas PNG tujuan (opsional, lihat batasan di deskripsi tool)."
            },
            fullPage: {
                type: "boolean",
                description: "true = screenshot seluruh halaman, bukan hanya viewport. Bawaan false."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const session = getSession(sessionNameOf(args));
            const page = pageAt(session, args.tab);

            await assertPageAllowed(page);
            const dataDir = resolveDataDir(context);

            let target;

            if (args.path) {

                target = path.resolve(String(args.path));

                if (!target.toLowerCase().endsWith(".png")) {
                    return {
                        success: false,
                        error: "Path screenshot harus berakhiran .png."
                    };
                }

                const allowedRoots = [dataDir, process.cwd()];

                const inside = allowedRoots.some(
                    root => isInsidePath(target, path.resolve(root))
                );

                if (!inside) {
                    return {
                        success: false,
                        error:
                            "Path screenshot berada di luar folder " +
                            "yang diizinkan (folder data Damar atau " +
                            `folder kerja). Tujuan: ${target}`
                    };
                }

            } else {

                const outDir = path.join(dataDir, "browser-output");

                fs.mkdirSync(outDir, { recursive: true });

                const stamp = new Date()
                    .toISOString()
                    .replace(/[:.]/g, "-");

                target = path.join(
                    outDir,
                    `screenshot-${sessionNameOf(args)}-${stamp}.png`
                );

            }

            fs.mkdirSync(path.dirname(target), { recursive: true });

            await page.screenshot({
                path: target,
                fullPage: args.fullPage === true
            });

            return {
                success: true,
                data: {
                    path: target,
                    url: page.url()
                }
            };

        } catch (err) {

            return {
                success: false,
                error: err.message
            };

        }

    }

}

module.exports = BrowserScreenshotTool;
