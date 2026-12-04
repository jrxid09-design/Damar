const fs = require("fs");
const fsp = require("fs").promises;
const path = require("path");
const zlib = require("zlib");
const {
    detectFormat,
    createZip,
    buildTar,
    collectInputFiles
} = require("./archiveCore");

class ArchiveCreateTool {

    constructor() {

        this.name = "archive_create";

        this.description =
            "Buat arsip baru (.zip, .tar, .tar.gz/.tgz) dari daftar berkas " +
            "dan/atau folder (folder dimasukkan rekursif; tautan simbolik " +
            "dilewati, tidak diikuti). Arsip tujuan yang sudah ada tidak " +
            "ditimpa kecuali overwrite=true. Arsip tidak boleh memuat " +
            "dirinya sendiri.";

        this.parameters = {
            inputs: {
                type: "array",
                description: "Daftar path berkas/folder yang dimasukkan ke arsip."
            },
            archivePath: {
                type: "string",
                description: "Path arsip hasil, berakhiran .zip, .tar, .tar.gz, atau .tgz."
            },
            overwrite: {
                type: "boolean",
                description: "Izinkan menimpa arsip tujuan yang sudah ada. Bawaan false."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            if (!Array.isArray(args.inputs) || args.inputs.length === 0) {
                return {
                    success: false,
                    error: "Parameter 'inputs' wajib berupa daftar path tidak kosong."
                };
            }

            if (!args.archivePath) {
                return {
                    success: false,
                    error: "Parameter 'archivePath' wajib diisi."
                };
            }

            const archivePath = path.resolve(args.archivePath);
            const format = detectFormat(archivePath);
            const overwrite = args.overwrite === true;

            if (fs.existsSync(archivePath) && !overwrite) {
                return {
                    success: false,
                    error: `Arsip tujuan sudah ada: ${archivePath}. ` +
                        "Set overwrite=true untuk menimpa."
                };
            }

            const { files, skipped } = await collectInputFiles(args.inputs);

            // Arsip tidak boleh memuat dirinya sendiri.
            if (files.some(f => path.resolve(f.source) === archivePath)) {
                return {
                    success: false,
                    error: "Arsip tujuan termasuk dalam masukan; keluarkan dari 'inputs'."
                };
            }

            if (files.length === 0) {
                return {
                    success: false,
                    error: "Tidak ada berkas yang bisa dimasukkan ke arsip."
                };
            }

            let buffer;

            if (format === "zip") {
                buffer = await createZip(files);
            } else if (format === "tar") {
                buffer = buildTar(files);
            } else {
                buffer = zlib.gzipSync(buildTar(files));
            }

            await fsp.mkdir(path.dirname(archivePath), { recursive: true });
            await fsp.writeFile(archivePath, buffer);

            return {
                success: true,
                data: {
                    path: archivePath,
                    format,
                    size: buffer.length,
                    entries: files.map(f => f.arcname),
                    skipped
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

module.exports = ArchiveCreateTool;
