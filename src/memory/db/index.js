const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const Database = require("./Database");
const migrate = require("./migrate");

const logger = require("../../utils/logger");

const DEFAULT_FILE = path.join(
    __dirname, "..", "..", "..", "data", "memory.db"
);

function isTestProcess(env = process.env) {
    if (env.NODE_ENV === "test" || env.DAMAR_CORE_TEST_FIXTURES === "1") return true;
    if (Array.isArray(process.execArgv) && process.execArgv.some(a => a === "--test" || a.startsWith("--test-"))) return true;
    if (Array.isArray(process.argv) && process.argv.some(a => /\.test\.[cm]?js$/i.test(String(a)))) return true;
    return false;
}

function isProdMemoryPath(filePath, env = process.env) {
    if (!filePath) return true;
    const resolved = path.resolve(filePath).toLowerCase();
    if (resolved === path.resolve(DEFAULT_FILE).toLowerCase()) return true;
    const localApp = env.DAMAR_USER_LOCALAPPDATA || env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const prodProfileDb = path.resolve(localApp, "DAMAR", "profile", "memory.db").toLowerCase();
    return resolved === prodProfileDb;
}

function resolveMemoryDbFile(env = process.env) {
    const requested = env.DAMAR_MEMORY_DB;
    if (isTestProcess(env)) {
        if (requested && path.isAbsolute(requested) && !isProdMemoryPath(requested, env)) {
            return path.resolve(requested);
        }
        const isolated = path.join(os.tmpdir(), `damar-test-memory-${process.pid}-${crypto.randomBytes(4).toString("hex")}.db`);
        env.DAMAR_MEMORY_DB = isolated;
        return isolated;
    }
    return requested ?? DEFAULT_FILE;
}

/**
 * Basis data memori dipisahkan dari data/damar.db yang menyimpan
 * riwayat percakapan lama, supaya skema lama tidak perlu diubah
 * dan basis memori bisa dipindahkan/di-backup sendiri.
 */
const database = new Database(resolveMemoryDbFile(process.env));

let initialized = null;

async function initialize() {

    if (initialized) {
        return initialized;
    }

    initialized = (async () => {

        await database.open();

        const executed = await migrate(database, { logger });

        if (executed.length === 0) {
            logger.info("[memory] skema sudah mutakhir");
        }

        return database;

    })();

    return initialized;

}

module.exports = {
    database,
    initialize,
    file: database.file
};
