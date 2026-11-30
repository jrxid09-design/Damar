const path = require("path");
const {
    detectFormat,
    readArchiveBuffer,
    listZip,
    listTar
} = require("./archiveCore");

class ArchiveListTool {

    constructor() {

        this.name = "archive_list";

        // Efek dinyatakan (dibaca gerbang efek ToolRegistry): hanya membaca state lokal.
        this.effectClass = "READ_LOCAL_STATE";

        this.description =
            "Daftar isi arsip tanpa mengekstrak. Format yang didukung: " +
            ".zip, .tar, .tar.gz/.tgz (format lain seperti .7z/.rar tidak " +
            "didukung). Nama entri yang tidak aman (absolut/traversal) " +
            "membuat operasi ditolak.";

        this.parameters = {
            path: {
                type: "string",
                description: "Path berkas arsip (.zip, .tar, .tar.gz, .tgz)."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            if (!args.path) {
                return {
                    success: false,
                    error: "Parameter 'path' wajib diisi."
                };
            }

            const archivePath = path.resolve(args.path);
            const format = detectFormat(archivePath);

            const entries = format === "zip"
                ? await listZip(await readArchiveBuffer(archivePath))
                : await listTar(archivePath, format);

            return {
                success: true,
                data: {
                    path: archivePath,
                    format,
                    count: entries.length,
                    entries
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

module.exports = ArchiveListTool;
