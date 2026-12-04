/**
 * Inti plugin archive: penjaga keamanan + pembaca/penulis ZIP dan TAR.
 *
 * ZIP memakai JSZip — dependensi yang SUDAH ada di produk (dipakai
 * juga pembaca KMZ Mata Dewa). TAR dibaca/ditulis dengan parser ustar
 * di berkas ini (API Node bawaan saja); .tar.gz lewat node:zlib.
 * Format .7z/.rar TIDAK didukung: tidak ada pustaka aman untuk itu di
 * produk dan tidak boleh menambah dependensi.
 *
 * Penjaga yang berlaku untuk semua jalur ekstrak:
 *  - nama entri absolut, drive-letter, atau mengandung segmen ".."
 *    ditolak (zip-slip), termasuk sebelum pustaka menormalisasi;
 *  - hasil resolve tiap entri wajib tetap di dalam folder tujuan;
 *  - batas jumlah entri, ukuran per berkas, dan ukuran total ekstrak,
 *    dihitung dari byte NYATA (ZIP di-stream, tidak dimuat utuh);
 *  - ekstrak atomik lewat folder staging (gagal = tujuan tidak berubah);
 *  - berkas tujuan yang sudah ada tidak ditimpa tanpa flag eksplisit.
 */

const fs = require("fs");
const fsp = require("fs").promises;
const path = require("path");
const zlib = require("zlib");

const LIMITS = {
    maxArchiveBytes: 100 * 1024 * 1024,   // berkas arsip di disk
    maxTarBytes: 256 * 1024 * 1024,       // buffer tar sesudah gunzip
    maxEntries: 10000,
    maxSingleBytes: 100 * 1024 * 1024,    // satu berkas hasil ekstrak
    maxTotalBytes: 256 * 1024 * 1024      // total hasil ekstrak / isi arsip baru
};

function detectFormat(archivePath) {

    const lower = String(archivePath).toLowerCase();

    if (lower.endsWith(".zip")) return "zip";
    if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
    if (lower.endsWith(".tar")) return "tar";

    throw new Error(
        "Format tidak didukung. Yang didukung: .zip, .tar, .tar.gz/.tgz."
    );

}

/**
 * Normalisasi + validasi nama entri arsip. Mengembalikan path relatif
 * dengan pemisah "/", atau melempar Error bila tidak aman.
 */
function validateEntryName(rawName) {

    const normalized = String(rawName).replace(/\\/g, "/");

    if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
        throw new Error(`Path arsip absolut ditolak: ${rawName}`);
    }

    const segments = normalized
        .split("/")
        .filter(s => s !== "" && s !== ".");

    if (segments.some(s => s === "..")) {
        throw new Error(`Path traversal di arsip ditolak: ${rawName}`);
    }

    const key = segments.join("/");

    if (!key) {
        throw new Error(`Nama entri arsip kosong ditolak: ${rawName}`);
    }

    return key;

}

/** Resolve entri di dalam folder tujuan; lempar bila hasilnya keluar. */
function resolveWithin(destDir, entryName) {

    const dest = path.resolve(destDir);
    const target = path.resolve(dest, entryName);

    if (target !== dest && !target.startsWith(dest + path.sep)) {
        throw new Error(`Entri keluar dari folder tujuan: ${entryName}`);
    }

    return target;

}

async function readArchiveBuffer(archivePath) {

    const stat = await fsp.stat(archivePath);

    if (!stat.isFile()) {
        throw new Error("Target arsip bukan berkas.");
    }

    if (stat.size > LIMITS.maxArchiveBytes) {
        throw new Error(
            `Berkas arsip terlalu besar (${stat.size} byte; batas ${LIMITS.maxArchiveBytes}).`
        );
    }

    return fsp.readFile(archivePath);

}

// ---------------------------------------------------------------- ZIP

function loadJSZip() {

    try {
        return require("jszip");
    } catch {
        throw new Error(
            "Pustaka 'jszip' tidak ditemukan. Ia adalah dependensi produk " +
            "Damar; jalankan instalasi dependensi produk terlebih dulu."
        );
    }

}

/**
 * Pindai nama entri MENTAH dari central directory ZIP (sebelum JSZip
 * menormalisasi nama) dan validasi satu per satu — pola yang sama
 * dengan pembaca KMZ Mata Dewa di produk. Tanpa ini, nama traversal
 * bisa berubah bentuk lebih dulu dan lolos dari pesan penolakan yang
 * sebenarnya, walau tetap tidak bisa keluar folder tujuan.
 */
function findEocdOffset(buffer) {
    const minOff = Math.max(0, buffer.length - 22 - 0xffff);
    for (let i = buffer.length - 22; i >= minOff; i--) {
        if (buffer.readUInt32LE(i) === 0x06054b50) return i;
    }
    return -1;
}

function assertZipRawNamesSafe(buffer) {

    const sig = Buffer.from([0x50, 0x4b, 0x01, 0x02]); // PK\x01\x02
    const seen = new Set();
    const eocd = findEocdOffset(buffer);
    let offset = eocd >= 0 ? buffer.readUInt32LE(eocd + 16) : 0;
    const end = eocd >= 0 ? eocd : buffer.length;
    if (offset < 0 || offset >= buffer.length) offset = 0;
    let found = 0;

    while (offset + 46 <= end) {

        const idx = buffer.indexOf(sig, offset);
        if (idx === -1 || idx + 46 > end) break;

        const nameLen = buffer.readUInt16LE(idx + 28);
        const extraLen = buffer.readUInt16LE(idx + 30);
        const commentLen = buffer.readUInt16LE(idx + 32);
        const rawName = buffer
            .subarray(idx + 46, idx + 46 + nameLen)
            .toString("utf8");

        found++;

        if (!rawName.endsWith("/")) {
            const key = validateEntryName(rawName);
            if (seen.has(key)) {
                throw new Error(`Path ZIP duplikat ditolak: ${key}`);
            }
            seen.add(key);
        } else {
            validateEntryName(rawName.slice(0, -1));
        }

        offset = idx + 46 + nameLen + extraLen + commentLen;

    }

    if (found === 0) {
        throw new Error("Bukan arsip ZIP yang sah (central directory tidak ditemukan).");
    }

    if (found > LIMITS.maxEntries) {
        throw new Error(`Jumlah entri melebihi batas ${LIMITS.maxEntries}.`);
    }

    return found;

}

async function listZip(buffer) {

    const rawCount = assertZipRawNamesSafe(buffer);

    const JSZip = loadJSZip();
    const zip = await JSZip.loadAsync(buffer);
    const zipFiles = Object.values(zip.files);

    if (rawCount !== zipFiles.length) {
        throw new Error(`Jumlah record central directory ZIP (${rawCount}) tidak cocok dengan entri JSZip (${zipFiles.length}).`);
    }

    const entries = [];

    for (const file of zipFiles) {

        const name = validateEntryName(file.name);

        entries.push({
            name,
            directory: file.dir === true,
            size: file._data?.uncompressedSize ?? null
        });

        if (entries.length > LIMITS.maxEntries) {
            throw new Error(`Jumlah entri melebihi batas ${LIMITS.maxEntries}.`);
        }

    }

    return entries;

}

async function extractZip(buffer, destDir, overwrite) {

    const rawCount = assertZipRawNamesSafe(buffer);

    const JSZip = loadJSZip();
    const zip = await JSZip.loadAsync(buffer);
    const zipFiles = Object.values(zip.files);

    if (rawCount !== zipFiles.length) {
        throw new Error(`Jumlah record central directory ZIP (${rawCount}) tidak cocok dengan entri JSZip (${zipFiles.length}).`);
    }

    // Pra-validasi SEMUA entri sebelum satu berkas pun ditulis.
    const plan = [];
    let total = 0;

    for (const file of zipFiles) {

        const name = validateEntryName(file.name);
        const target = resolveWithin(destDir, name);

        if (file.dir) {
            plan.push({ directory: true, target });
            continue;
        }

        const declared = file._data?.uncompressedSize ?? null;

        if (declared !== null && declared > LIMITS.maxSingleBytes) {
            throw new Error(`Entri terlalu besar: ${name} (${declared} byte).`);
        }

        total += declared ?? 0;

        if (total > LIMITS.maxTotalBytes) {
            throw new Error(`Total isi arsip melebihi batas ${LIMITS.maxTotalBytes} byte.`);
        }

        if (!overwrite && fs.existsSync(target)) {
            throw new Error(
                `Berkas tujuan sudah ada: ${target}. ` +
                "Set overwrite=true untuk menimpa."
            );
        }

        plan.push({ directory: false, target, name, file });
    }

    if (plan.length > LIMITS.maxEntries) {
        throw new Error(`Jumlah entri melebihi batas ${LIMITS.maxEntries}.`);
    }

    // AUDIT3-007: ukuran terdeklarasi hanya untuk penolakan dini; batas
    // ditegakkan dari byte terdekompresi NYATA saat streaming ke staging.
    const budget = { total: 0 };

    return stagedExtract(destDir, plan, async (item, stagedTarget) =>
        streamZipEntry(item.file, item.name, stagedTarget, budget), overwrite);

}

/** Alirkan satu entri ZIP ke berkas, menghitung byte nyata; batal saat lewat batas. */
function streamZipEntry(file, name, target, budget) {

    return new Promise((resolve, reject) => {

        const out = fs.createWriteStream(target, { flags: "wx" });
        const stream = file.internalStream("nodebuffer");
        let size = 0;
        let done = false;
        let waiting = false;

        const fail = err => {
            if (done) return;
            done = true;
            try { stream.pause(); } catch {}
            out.destroy();
            out.once("close", () => reject(err));
        };

        stream.on("data", chunk => {
            if (done) return;
            size += chunk.length;
            if (size > LIMITS.maxSingleBytes) {
                return fail(new Error(`Entri terlalu besar: ${name} (ukuran nyata melebihi ${LIMITS.maxSingleBytes} byte).`));
            }
            if (budget.total + size > LIMITS.maxTotalBytes) {
                return fail(new Error(`Total ekstrak melebihi batas ${LIMITS.maxTotalBytes} byte (ukuran nyata).`));
            }
            if (!out.write(chunk) && !waiting) {
                // pause JSZip tidak seketika: potongan susulan tetap ditulis, satu listener drain saja.
                waiting = true;
                stream.pause();
                out.once("drain", () => { waiting = false; if (!done) stream.resume(); });
            }
        });

        stream.on("error", err => fail(new Error(`Entri ZIP rusak: ${name}: ${err.message}`)));

        stream.on("end", () => {
            if (done) return;
            done = true;
            out.end(() => {
                budget.total += size;
                resolve(size);
            });
        });

        out.on("error", err => fail(err));

        stream.resume();

    });

}

/** Folder leluhur terdekat yang sudah ada (staging dibuat di volume yang sama). */
function existingAncestor(dir) {

    let current = path.resolve(dir);

    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }

    return current;

}

/**
 * Ekstrak ATOMIK (AUDIT3-007): semua entri ditulis ke folder staging di
 * leluhur tujuan; tujuan baru disentuh hanya bila SELURUH ekstrak sukses.
 * Gagal/terganggu = staging dihapus, tujuan tidak berubah. Bila tujuan
 * sudah ada, berkas dipindah satu per satu dan setiap langkah dibalik
 * bila satu pemindahan gagal (berkas yang ditimpa dipulihkan).
 *
 * @param {string} destDir
 * @param {Array} plan   item {directory, target, name, ...} hasil pra-validasi
 * @param {(item, stagedTarget) => Promise<number>} writeItem  tulis isi, kembalikan ukuran
 */
function recoverOrphanStaging(parentDir) {
    let entries;
    try { entries = fs.readdirSync(parentDir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
        if (!ent.isDirectory() || !ent.name.startsWith(".damar-extract-")) continue;
        const dir = path.join(parentDir, ent.name);
        const journalFile = path.join(dir, "journal.json");
        try {
            if (fs.existsSync(journalFile)) {
                const j = JSON.parse(fs.readFileSync(journalFile, "utf8"));
                const items = Array.isArray(j.items) ? j.items : [];
                for (let i = items.length - 1; i >= 0; i--) {
                    const it = items[i];
                    if (!it || it.directory) continue;
                    const target = path.join(j.dest, it.rel);
                    const backup = path.join(j.backupDir, String(it.index));
                    const stagedFile = path.join(j.payload, it.rel);
                    if (it.hadOriginal) {
                        if (fs.existsSync(backup)) {
                            try { fs.rmSync(target, { force: true }); } catch {}
                            try { fs.renameSync(backup, target); } catch {}
                        }
                    } else if (!fs.existsSync(stagedFile) && fs.existsSync(target)) {
                        try { fs.rmSync(target, { force: true }); } catch {}
                    }
                }
            }
        } catch {}
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

async function stagedExtract(destDir, plan, writeItem, overwrite = false) {

    const dest = path.resolve(destDir);
    const parentDir = existingAncestor(path.dirname(dest));
    recoverOrphanStaging(parentDir);
    const staging = await fsp.mkdtemp(path.join(parentDir, ".damar-extract-"));
    const payload = path.join(staging, "payload");

    try {

        await fsp.mkdir(payload);

        const items = [];

        for (const item of plan) {

            const rel = path.relative(dest, item.target);
            const staged = resolveWithin(payload, rel);

            if (item.directory) {
                await fsp.mkdir(staged, { recursive: true });
                items.push({ directory: true, rel });
                continue;
            }

            await fsp.mkdir(path.dirname(staged), { recursive: true });
            const size = await writeItem(item, staged);
            items.push({ directory: false, rel, size });

        }

        if (!fs.existsSync(dest)) {

            await fsp.mkdir(path.dirname(dest), { recursive: true });
            await fsp.rename(payload, dest);

        } else {

            await mergeInto(payload, dest, items, path.join(staging, "backup"), overwrite, staging);

        }

        return items
            .filter(i => !i.directory)
            .map(i => ({ path: path.join(dest, i.rel), size: i.size }));

    } finally {

        await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});

    }

}

/**
 * AUDIT4-003: overwrite hanya berkas menimpa berkas. Bila tujuan (atau
 * leluhurnya di dalam dest) sudah ada dengan tipe berbeda dari item
 * arsip (folder vs berkas), SELURUH ekstrak ditolak sebelum apa pun
 * dipindah: folder Owner tidak pernah dipindah ke backup lalu terhapus.
 */
function assertMergeable(dest, items) {

    const kind = p => {
        try { return fs.statSync(p).isDirectory() ? "folder" : "berkas"; }
        catch { return null; }
    };

    for (const item of items) {

        const want = item.directory ? "folder" : "berkas";
        const target = path.join(dest, item.rel);
        const have = kind(target);

        if (have && have !== want) {
            throw new Error(
                `Ekstrak ditolak: tujuan ${target} sudah ada sebagai ${have}, ` +
                `arsip memuat ${want} bernama sama. overwrite hanya menimpa berkas dengan berkas; ` +
                "tidak ada yang diubah."
            );
        }

        for (let d = path.dirname(target); d.length > dest.length; d = path.dirname(d)) {
            if (kind(d) === "berkas") {
                throw new Error(
                    `Ekstrak ditolak: ${d} di tujuan adalah berkas, arsip memuat isi di bawahnya; ` +
                    "tidak ada yang diubah."
                );
            }
        }

    }

}

async function mergeInto(payload, dest, items, backupDir, overwrite = false, staging = null) {

    assertMergeable(dest, items);

    if (staging) {
        const journal = {
            dest,
            backupDir,
            payload,
            items: items.map((it, index) => ({
                index,
                rel: it.rel,
                directory: it.directory,
                hadOriginal: !it.directory && fs.existsSync(path.join(dest, it.rel)),
            })),
        };
        const fd = fs.openSync(path.join(staging, "journal.json"), "w");
        try { fs.writeFileSync(fd, JSON.stringify(journal)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }

    const undo = [];

    try {

        await fsp.mkdir(backupDir);

        const ensureDir = async dir => {
            const missing = [];
            for (let d = dir; !fs.existsSync(d); d = path.dirname(d)) missing.unshift(d);
            for (const d of missing) {
                await fsp.mkdir(d);
                undo.push(async () => fsp.rmdir(d));
            }
        };

        for (const [index, item] of items.entries()) {

            const target = path.join(dest, item.rel);

            if (item.directory) {
                await ensureDir(target);
                continue;
            }

            await ensureDir(path.dirname(target));

            const stagedFile = path.join(payload, item.rel);
            if (!overwrite) {
                if (fs.existsSync(target)) {
                    throw new Error(`Berkas tujuan sudah ada: ${target}. Set overwrite=true untuk menimpa.`);
                }
                try {
                    await fsp.link(stagedFile, target);
                } catch (linkErr) {
                    if (linkErr?.code === "EXDEV" || linkErr?.code === "EPERM") {
                        await fsp.copyFile(stagedFile, target, fs.constants.COPYFILE_EXCL);
                    } else {
                        throw linkErr;
                    }
                }
                await fsp.unlink(stagedFile);
                undo.push(async () => fsp.rm(target, { force: true }));
                continue;
            }

            if (fs.existsSync(target)) {
                const backup = path.join(backupDir, String(index));
                await fsp.rename(target, backup);
                undo.push(async () => fsp.rename(backup, target));
            }

            await fsp.rename(stagedFile, target);
            undo.push(async () => fsp.rm(target, { force: true }));

        }

    } catch (err) {

        for (const step of undo.reverse()) {
            await step().catch(() => {});
        }

        throw err;

    }

}

async function createZip(files) {

    const JSZip = loadJSZip();
    const zip = new JSZip();

    for (const file of files) {
        zip.file(file.arcname, file.data);
    }

    return zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE"
    });

}

// ---------------------------------------------------------------- TAR
// Parser/penulis ustar minimal: header 512 byte, mendukung prefix
// ustar, nama panjang GNU ('L'), dan header pax ('x'/'g', kunci path).

function readTarString(buf, offset, length) {

    const slice = buf.subarray(offset, offset + length);
    const end = slice.indexOf(0);
    return slice.subarray(0, end === -1 ? length : end).toString("utf8");

}

function parseTarOctal(buf, offset, length) {

    const text = buf
        .subarray(offset, offset + length)
        .toString("ascii")
        .replace(/\0/g, " ")
        .trim();

    if (text === "") return 0;

    const value = Number.parseInt(text, 8);

    if (!Number.isFinite(value) || value < 0) {
        throw new Error("Header tar rusak: angka oktal tidak sah.");
    }

    return value;

}

function verifyTarChecksum(header) {

    const stored = parseTarOctal(header, 148, 8);
    let sum = 0;

    for (let i = 0; i < 512; i++) {
        sum += (i >= 148 && i < 156) ? 0x20 : header[i];
    }

    if (sum !== stored) {
        throw new Error("Header tar rusak: checksum tidak cocok.");
    }

}

/** Ekstrak nilai "path" dari data header pax (rekaman "LEN key=value\n"). */
function parsePaxPath(data) {

    const text = data.toString("utf8");
    let pos = 0;

    while (pos < text.length) {

        const space = text.indexOf(" ", pos);
        if (space === -1) break;

        const len = Number.parseInt(text.slice(pos, space), 10);
        if (!Number.isFinite(len) || len <= 0) break;

        const record = text.slice(space + 1, pos + len - 1);
        const eq = record.indexOf("=");

        if (eq > 0 && record.slice(0, eq) === "path") {
            return record.slice(eq + 1);
        }

        pos += len;

    }

    return null;

}

function parseTar(buffer) {

    if (buffer.length > LIMITS.maxTarBytes) {
        throw new Error(`Isi tar melebihi batas ${LIMITS.maxTarBytes} byte.`);
    }

    const entries = [];
    let offset = 0;
    let pendingName = null;

    while (offset + 512 <= buffer.length) {

        const header = buffer.subarray(offset, offset + 512);

        if (header.every(b => b === 0)) break;

        verifyTarChecksum(header);

        const size = parseTarOctal(header, 124, 12);
        const typeflag = String.fromCharCode(header[156] || 0x30);
        const prefix = readTarString(header, 345, 155);
        const baseName = readTarString(header, 0, 100);

        let name = prefix ? `${prefix}/${baseName}` : baseName;

        if (pendingName) {
            name = pendingName;
            pendingName = null;
        }

        const dataStart = offset + 512;
        const dataEnd = dataStart + size;

        if (dataEnd > buffer.length) {
            throw new Error("Arsip tar terpotong di tengah entri.");
        }

        if (typeflag === "L") {
            pendingName = buffer
                .subarray(dataStart, dataEnd)
                .toString("utf8")
                .replace(/\0[\s\S]*$/, "");
        } else if (typeflag === "x" || typeflag === "g") {
            const paxPath = parsePaxPath(buffer.subarray(dataStart, dataEnd));
            if (paxPath) pendingName = paxPath;
        } else if (typeflag === "5") {
            entries.push({ name, directory: true, size: 0, dataOffset: dataStart });
        } else if (typeflag === "0" || typeflag === "\0" || typeflag === "") {
            entries.push({ name, directory: false, size, dataOffset: dataStart });
        } else {
            throw new Error(
                `Tipe entri tar tidak didukung: "${typeflag}" pada ${name}. ` +
                "Hanya berkas dan folder biasa yang didukung (tautan ditolak)."
            );
        }

        if (entries.length > LIMITS.maxEntries) {
            throw new Error(`Jumlah entri melebihi batas ${LIMITS.maxEntries}.`);
        }

        offset = dataStart + Math.ceil(size / 512) * 512;

    }

    return entries;

}

async function loadTarBuffer(archivePath, format) {

    const raw = await readArchiveBuffer(archivePath);

    if (format === "tar.gz") {

        let buffer;

        try {
            buffer = zlib.gunzipSync(raw, { maxOutputLength: LIMITS.maxTarBytes });
        } catch (err) {
            throw new Error(`Gagal membuka gzip: ${err.message}`);
        }

        return buffer;

    }

    return raw;

}

async function listTar(archivePath, format) {

    const buffer = await loadTarBuffer(archivePath, format);
    const entries = parseTar(buffer);

    return entries.map(e => ({
        name: validateEntryName(e.name),
        directory: e.directory,
        size: e.directory ? 0 : e.size
    }));

}

async function extractTar(archivePath, format, destDir, overwrite) {

    const buffer = await loadTarBuffer(archivePath, format);
    const entries = parseTar(buffer);

    // Pra-validasi semua entri sebelum menulis.
    const plan = [];
    let total = 0;

    for (const entry of entries) {

        const name = validateEntryName(entry.name);
        const target = resolveWithin(destDir, name);

        if (entry.directory) {
            plan.push({ directory: true, target });
            continue;
        }

        if (entry.size > LIMITS.maxSingleBytes) {
            throw new Error(`Entri terlalu besar: ${name} (${entry.size} byte).`);
        }

        total += entry.size;

        if (total > LIMITS.maxTotalBytes) {
            throw new Error(`Total isi arsip melebihi batas ${LIMITS.maxTotalBytes} byte.`);
        }

        if (!overwrite && fs.existsSync(target)) {
            throw new Error(
                `Berkas tujuan sudah ada: ${target}. ` +
                "Set overwrite=true untuk menimpa."
            );
        }

        plan.push({
            directory: false,
            target,
            data: buffer.subarray(entry.dataOffset, entry.dataOffset + entry.size)
        });

    }

    // Ukuran entri tar = panjang data NYATA di buffer (parseTar menolak
    // header yang melampaui isi), buffer sendiri dibatasi maxTarBytes.
    // ponytail: tar dibaca utuh ke memori (maks maxTarBytes); streaming bila batas itu dinaikkan.
    return stagedExtract(destDir, plan, async (item, stagedTarget) => {
        await fsp.writeFile(stagedTarget, item.data, { flag: "wx" });
        return item.data.length;
    }, overwrite);

}

function writeTarOctal(header, value, offset, length) {

    const text = value.toString(8).padStart(length - 1, "0") + "\0";
    header.write(text, offset, length, "ascii");

}

function buildTarHeader(name, size, typeflag) {

    let nameField = name;
    let prefixField = "";

    if (Buffer.byteLength(name) > 100) {

        // Pecah di batas "/" terakhir yang muat: prefix <= 155, nama <= 100.
        const parts = name.split("/");
        let split = -1;

        for (let i = parts.length - 1; i > 0; i--) {

            const prefix = parts.slice(0, i).join("/");
            const rest = parts.slice(i).join("/");

            if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100) {
                split = i;
                prefixField = prefix;
                nameField = rest;
                break;
            }

        }

        if (split === -1) {
            throw new Error(`Nama entri tar terlalu panjang: ${name}`);
        }

    }

    const header = Buffer.alloc(512, 0);

    header.write(nameField, 0, 100, "utf8");
    writeTarOctal(header, 0o644, 100, 8);
    writeTarOctal(header, 0, 108, 8);
    writeTarOctal(header, 0, 116, 8);
    writeTarOctal(header, size, 124, 12);
    writeTarOctal(header, Math.floor(Date.now() / 1000), 136, 12);
    header.write(typeflag, 156, 1, "ascii");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");

    if (prefixField) {
        header.write(prefixField, 345, 155, "utf8");
    }

    // Checksum: jumlah semua byte dengan bidang checksum sebagai spasi.
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");

    return header;

}

function buildTar(files) {

    const chunks = [];

    for (const file of files) {

        chunks.push(buildTarHeader(file.arcname, file.data.length, "0"));

        chunks.push(file.data);

        const pad = (512 - (file.data.length % 512)) % 512;
        if (pad > 0) chunks.push(Buffer.alloc(pad, 0));

    }

    chunks.push(Buffer.alloc(1024, 0)); // dua blok nol penutup

    return Buffer.concat(chunks);

}

// ------------------------------------------------------- berkas sumber

/**
 * Kumpulkan berkas dari daftar path masukan (berkas atau folder,
 * rekursif). Tautan simbolik dilewati dan dicatat, tidak diikuti.
 * @returns {Promise<{files:Array<{arcname:string, data:Buffer, source:string}>,
 *   skipped:Array<{source:string, reason:string}>}>}
 */
async function collectInputFiles(inputs) {

    const files = [];
    const skipped = [];
    let total = 0;

    async function addFile(absPath, arcname) {

        const data = await fsp.readFile(absPath);

        if (data.length > LIMITS.maxSingleBytes) {
            throw new Error(`Berkas terlalu besar: ${absPath} (${data.length} byte).`);
        }

        total += data.length;

        if (total > LIMITS.maxTotalBytes) {
            throw new Error(`Total isi arsip baru melebihi batas ${LIMITS.maxTotalBytes} byte.`);
        }

        files.push({ arcname, data, source: absPath });

        if (files.length > LIMITS.maxEntries) {
            throw new Error(`Jumlah entri melebihi batas ${LIMITS.maxEntries}.`);
        }

    }

    async function walk(absPath, arcname) {

        const stat = await fsp.lstat(absPath);

        if (stat.isSymbolicLink()) {
            skipped.push({ source: absPath, reason: "tautan simbolik dilewati" });
            return;
        }

        if (stat.isFile()) {
            await addFile(absPath, arcname);
            return;
        }

        if (stat.isDirectory()) {

            const children = await fsp.readdir(absPath);
            children.sort();

            for (const child of children) {
                await walk(
                    path.join(absPath, child),
                    `${arcname}/${child}`
                );
            }

            return;
        }

        skipped.push({ source: absPath, reason: "bukan berkas/folder biasa" });

    }

    for (const input of inputs) {

        const abs = path.resolve(String(input));

        if (!fs.existsSync(abs)) {
            throw new Error(`Path masukan tidak ditemukan: ${input}`);
        }

        await walk(abs, path.basename(abs));

    }

    return { files, skipped };

}

module.exports = {
    LIMITS,
    detectFormat,
    validateEntryName,
    resolveWithin,
    readArchiveBuffer,
    listZip,
    extractZip,
    createZip,
    listTar,
    extractTar,
    buildTar,
    collectInputFiles
};
