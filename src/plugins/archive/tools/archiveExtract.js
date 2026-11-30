const path = require("path");
const {
    detectFormat,
    readArchiveBuffer,
    extractZip,
    extractTar
} = require("./archiveCore");

class ArchiveExtractTool {

    constructor() {

        this.name = "archive_extract";

        this.description =
            "Ekstrak arsip (.zip, .tar, .tar.gz/.tgz) ke folder tujuan " +
            "dengan penjaga: entri zip-slip/traversal ditolak, jumlah dan " +
            "ukuran dibatasi, dan berkas yang sudah ada TIDAK ditimpa " +
            "kecuali overwrite=true diberikan secara eksplisit. Semua " +
            "entri divalidasi sebelum berkas pertama ditulis.";

        this.parameters = {
            path: {
                type: "string",
                description: "Path berkas arsip yang akan diekstrak."
            },
            destination: {
                type: "string",
                description: "Folder tujuan ekstrak (dibuat bila belum ada)."
            },
            overwrite: {
                type: "boolean",
                description: "Izinkan menimpa berkas tujuan yang sudah ada. Bawaan false."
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

            if (!args.destination) {
                return {
                    success: false,
                    error: "Parameter 'destination' wajib diisi."
                };
            }

            const archivePath = path.resolve(args.path);
            const destDir = path.resolve(args.destination);
            const format = detectFormat(archivePath);
            const overwrite = args.overwrite === true;

            const written = format === "zip"
                ? await extractZip(await readArchiveBuffer(archivePath), destDir, overwrite)
                : await extractTar(archivePath, format, destDir, overwrite);

            return {
                success: true,
                data: {
                    path: archivePath,
                    destination: destDir,
                    format,
                    extracted: written.length,
                    files: written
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

module.exports = ArchiveExtractTool;
