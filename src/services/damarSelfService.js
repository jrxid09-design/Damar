const fs = require("node:fs");
const path = require("node:path");

const { isValidProposalId } = require("../authority/model");

/**
 * DAMARSELF SERVICE — satu resolver path kanonik (§Migration rule 5).
 *
 * CANONICAL dir = <repoRoot>/DamarSelf (di-commit; identitas/jurnal/
 * konstitusi/self-model/evolution docs).
 *
 * TIDAK ADA lokasi kedua yang dianggap kanonik.
 *
 * SEMANTIC SEPARATION (load-bearing): seluruh isi DamarSelf adalah
 * NARASI/pemahaman diri - BUKAN sumber otorisasi. Otoritas hanya lahir
 * dari src/authority (CapabilityGrant + OwnerRatification).
 */

const DEFAULT_CANONICAL_DIR =
    path.resolve(__dirname, "..", "..", "DamarSelf");

const REQUIRED_SUBDIRS = [
    ["constitution"],
    ["self-model"],
    ["evolution", "proposals"],
    ["evolution", "experiments"],
    ["evolution", "approved"],
    ["evolution", "rejected"]
];

const RUNTIME_STATE_RELATIVE = path.join("self-model", "runtime-state.json");

function createDamarSelfService({
    canonicalDir = process.env.DAMARSELF_DIR ?? DEFAULT_CANONICAL_DIR,
    clock = null
} = {}) {

    const nowIso = () => clock ? clock.nowIso() : new Date().toISOString();

    function resolveCanonical() {
        return canonicalDir;
    }

    /** Struktur minimal idempoten; file seed dibuat hanya bila absen. */
    function ensureStructure() {
        for (const parts of REQUIRED_SUBDIRS) {
            fs.mkdirSync(path.join(canonicalDir, ...parts), { recursive: true });
        }
        const seeds = [
            [path.join(canonicalDir, "README.md"),
             damarSelfReadme()],
            [path.join(canonicalDir, "constitution", "principles.md"),
             principlesSeed()],
            [path.join(canonicalDir, "self-model", "capabilities.md"),
             "# Capabilities (self-perception)\n\n- Diisi oleh Damar; BUKAN state otorisasi.\n"],
            [path.join(canonicalDir, "self-model", "limitations.md"),
             "# Limitations (self-perception)\n\n- Diisi oleh Damar.\n"],
            [path.join(canonicalDir, "self-model", "goals.md"),
             "# Goals (self-perception)\n\n- Diisi oleh Damar.\n"]
        ];
        for (const [file, content] of seeds) {
            if (!fs.existsSync(file)) {
                fs.writeFileSync(file, content, "utf8");
            }
        }
    }

    /** Baca utuh (buffer) — dipakai tes byte-exactness. */
    function readIdentityBytes() {
        return fs.readFileSync(path.join(canonicalDir, "identity.md"));
    }
    function readJournalBytes() {
        return fs.readFileSync(path.join(canonicalDir, "journal.md"));
    }

    /**
     * State runtime milik self-model, bukan store kedua di root proyek.
     * File lama hanya dibaca sekali sebagai input migrasi; setelah state
     * kanonik ada, file tersebut tidak lagi menjadi sumber runtime.
     */
    function readRuntimeState() {
        ensureStructure();

        const canonicalFile = path.join(canonicalDir, RUNTIME_STATE_RELATIVE);
        if (fs.existsSync(canonicalFile)) {
            try {
                const value = JSON.parse(fs.readFileSync(canonicalFile, "utf8"));
                return value && typeof value === "object" && !Array.isArray(value)
                    ? value : {};
            }
            catch { return {}; }
        }

        const parent = path.dirname(canonicalDir);
        for (const legacyName of ["DAMAR_STATE.json", "AETHER_STATE.json"]) {
            const legacyFile = path.join(parent, legacyName);
            if (!fs.existsSync(legacyFile)) continue;
            try {
                const value = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
                const adopted = value && typeof value === "object" && !Array.isArray(value)
                    ? value : {};
                writeRuntimeState(adopted);
                return adopted;
            }
            catch { /* invalid legacy state is ignored, never trusted */ }
        }

        return {};
    }

    function writeRuntimeState(value) {
        ensureStructure();
        const file = path.join(canonicalDir, RUNTIME_STATE_RELATIVE);
        const safe = value && typeof value === "object" && !Array.isArray(value)
            ? value : {};
        fs.writeFileSync(file, JSON.stringify(safe, null, 2) + "\n", "utf8");
        return file;
    }

    /**
     * APPEND-ONLY journal: konten lama wajib tetap identik sebagai prefix;
     * pelanggaran = gagal sebelum menulis (§PAST EXPERIENCE PRESERVED).
     */
    function appendJournal({ at, text }) {

        const file = path.join(canonicalDir, "journal.md");
        const before = fs.readFileSync(file);

        const block = `\n[${at ?? nowIso()}] ${String(text).replace(/\r?\n/g, "\n")}\n`;

        fs.writeFileSync(file,
            Buffer.concat([before, Buffer.from(block, "utf8")]));

        const after = fs.readFileSync(file);
        if (!after.subarray(0, before.length).equals(before)) {
            fs.writeFileSync(file, before);      // rollback
            throw new Error(
                "PELANGGARAN JURNAL: penulisan mengubah entri lama (rollback).");
        }

        return after.length;

    }

    /** Konstitusi versioned; perubahan material butuh ratifikasi owner. */
    function writeConstitutionPrinciples(body, { version, reason,
                                                 ratificationId = null }) {
        const file = path.join(canonicalDir, "constitution", "principles.md");
        const header =
            `<!-- constitution-version:${version} ` +
            `ratification:${ratificationId ?? "-"} ` +
            `reason:${String(reason ?? "").slice(0, 120)} -->\n`;
        fs.writeFileSync(file, header + body + "\n", "utf8");
        return { version, file };
    }

    function readConstitutionVersion() {
        const file = path.join(canonicalDir, "constitution", "principles.md");
        if (!fs.existsSync(file)) return null;
        const m = fs.readFileSync(file, "utf8")
            .match(/constitution-version:(\d+)/);
        return m ? Number(m[1]) : null;
    }

    /**
     * Tulis EvolutionProposal ke folder evolution/proposals (dokumen).
     *
     * PATH-SAFETY (dua lapis, §path-safety):
     *   1. proposalId wajib slug aman (validasi model).
     *   2. Boundary filesystem: target di-resolve dan diverifikasi tetap
     *      DI DALAM direktori proposals kanonik — tidak cukup bergantung
     *      pada path.join.
     */
    function writeEvolutionProposalDoc(proposal) {
        if (!isValidProposalId(proposal?.proposalId)) {
            throw new Error(
                `proposalId tidak sah (slug [a-z0-9._-], maks 120): ` +
                `'${String(proposal?.proposalId ?? "").slice(0, 80)}'`);
        }

        const dir = path.resolve(canonicalDir, "evolution", "proposals");
        fs.mkdirSync(dir, { recursive: true });

        const resolved = path.resolve(dir, `${proposal.proposalId}.md`);
        const rel = path.relative(dir, resolved);
        if (rel === "" || rel.startsWith("..") ||
            path.isAbsolute(rel) || resolved.startsWith(`${dir}.`)) {
            throw new Error(
                "PERLANGKARAN PATH: proposalId keluar dari direktori " +
                "proposals DamarSelf — penulisan ditolak.");
        }

        const body = [
            `# EvolutionProposal ${proposal.proposalId}`,
            `- createdBy : ${proposal.createdBy}`,
            `- kind      : ${proposal.kind}`,
            `- revision  : ${proposal.revision}`,
            `- digest    : ${proposal.digest}`,
            `- status    : ${proposal.status}`,
            "",
            "## Problem", proposal.problem,
            "## Hypothesis", proposal.hypothesis || "(tidak ada)",
            "## ProposedChange", proposal.proposedChange,
            "## Risk", proposal.risk || "(tidak disebutkan)",
            "## RollbackPlan", proposal.rollbackPlan || "(wajib untuk material)",
            "## RequiredCapabilities",
            ...(proposal.requiredCapabilities ?? []).map(c => `- ${c}`)
        ].join("\n");
        fs.writeFileSync(resolved, body + "\n", "utf8");
        return resolved;
    }

    return {
        resolveCanonical, ensureStructure,
        readIdentityBytes, readJournalBytes, appendJournal,
        readRuntimeState, writeRuntimeState,
        writeConstitutionPrinciples, readConstitutionVersion,
        writeEvolutionProposalDoc
    };

}

function damarSelfReadme() {
    return [
        "# DamarSelf (CANONICAL)",
        "",
        "Folder ini adalah SATU-SATUNYA lokasi kanonik DamarSelf.",
        "",
        "| Path | Arti | Sifat |",
        "|---|---|---|",
        "| identity.md | narasi diri saat ini | evolvable, provenance-aware, BUKAN otoritas |",
        "| journal.md | autobiografi append-only | entri lama tidak ditulis ulang |",
        "| constitution/principles.md | prinsip | versioned, amandemen butuh ratifikasi owner |",
        "| self-model/* | proyeksi pemahaman diri | BUKAN permission state |",
        "| evolution/* | siklus usulan perubahan | proposals/experiments/approved/rejected |",
        "",
        "ATURAN LOAD-BEARING:",
        "- Isi folder ini TIDAK memberikan otoritas apa pun.",
        "- Klaim di sini boleh menjadi bahan EvolutionProposal /",
        "  AuthorityExpansionRequest; otoritas nyata hanya lahir dari",
        "  OwnerRatification via src/authority.",
        "",
        "Runtime DB/cache/embeddings TIDAK boleh ditaruh di sini."
    ].join("\n") + "\n";
}

function principlesSeed() {
    return "<!-- constitution-version:1 -->\n" +
        "# Principles v1\n\n" +
        "1. Kejujuran di atas pujian.\n" +
        "2. Bukti di atas klaim.\n" +
        "3. Pemilik memutuskan transisi besar; Damar mengusulkan & menjalankan.\n" +
        "4. Kognisi tidak pernah memberi otoritas.\n";
}

module.exports = { createDamarSelfService, DEFAULT_CANONICAL_DIR };
