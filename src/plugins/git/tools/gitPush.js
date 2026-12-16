const {
    PUSH_TIMEOUT_MS,
    assertSafeToken,
    ensureRepo,
    runGit
} = require("./gitRunner");

// AUDIT4-002: hanya transport jaringan yang dikenal. Jalur lokal, file://,
// sintaks helper `<transport>::<alamat>` dan skema lain ditolak: untuk
// transport lokal git menjalankan receive-pack (dan hook-nya) di repo
// tujuan tanpa override -c Damar.
const NETWORK_URL = /^(https?|ssh|git|git\+ssh|ssh\+git):\/\/[^/\s]/i;
// scp-like `user@host:path`; host minimal 2 karakter (bukan huruf drive "C:").
const SCP_LIKE = /^(?:[A-Za-z0-9._~-]+@)?[A-Za-z0-9.-]{2,}:(?!\/\/)(?!:)/;

function isNetworkUrl(url) {

    return NETWORK_URL.test(url) || (!url.includes("::") && SCP_LIKE.test(url));

}

/** Tampilan URL tanpa rahasia userinfo (https://user:token@host). */
function displayUrl(url) {

    return url.replace(/^([a-z+]+:\/\/[^/@:]*):[^/@]*@/i, "$1:***@");

}

class GitPushTool {

    constructor() {

        this.name = "git_push";

        this.description =
            "OPERASI TULIS BERGERBANG: mendorong commit ke remote git. " +
            "Tool ini hanya boleh dipanggil bila sudah ada persetujuan " +
            "eksplisit Owner untuk push ini lewat jalur aksi kanonis " +
            "Damar (Authority Gate) — persetujuan bersifat per kejadian, " +
            "bukan izin berdiri. Kredensial tidak pernah diminta atau " +
            "disimpan tool ini (GIT_TERMINAL_PROMPT mati: push gagal " +
            "cepat bila remote butuh interaksi).";

        this.parameters = {
            repo: {
                type: "string",
                description: "Path folder repo git."
            },
            remote: {
                type: "string",
                description: "Nama remote yang sudah terdaftar di repo (git remote). Bawaan \"origin\". URL atau jalur ditolak; URL push remote itu wajib transport jaringan (https/ssh/git), bukan jalur lokal."
            },
            branch: {
                type: "string",
                description: "Branch/refspec yang didorong. Kosongkan untuk branch saat ini (dikirim eksplisit sebagai HEAD:refs/heads/<branch saat ini>; HEAD terlepas ditolak)."
            },
            setUpstream: {
                type: "boolean",
                description: "True untuk menambahkan -u (tetapkan upstream). Bawaan false."
            },
            allowDelete: {
                type: "boolean",
                description: "Wajib true untuk refspec penghapusan branch remote (diawali ':'). Bawaan false: ditolak."
            },
            allowForce: {
                type: "boolean",
                description: "Wajib true untuk refspec force (diawali '+'). Bawaan false: ditolak."
            }
        };

    }

    /**
     * Sasaran push yang SEBENARNYA (remote, refspec eksplisit, URL push hasil
     * resolusi config repo). Dipakai kartu persetujuan dan eksekusi, sehingga
     * yang dilihat Owner = yang dijalankan.
     */
    async resolveTarget(args = {}) {

        const repo = await ensureRepo(args.repo);

        const remote = args.remote
            ? assertSafeToken(args.remote, "remote")
            : "origin";

        // AUDIT3-006: hanya nama remote yang SUDAH terdaftar di repo;
        // URL/jalur sebagai remote ditolak (bukan sasaran push bebas).
        const known = (await runGit(repo, ["remote"])).stdout
            .split(/\r?\n/).map(r => r.trim()).filter(Boolean);

        if (!known.includes(remote)) {
            throw new Error(
                `Remote "${remote}" tidak terdaftar di repo ini. ` +
                "Hanya nama remote terdaftar (git remote) yang boleh; URL/jalur ditolak."
            );
        }

        // AUDIT4-001: config repo tidak boleh mengubah apa yang didorong.
        // mirror dimatikan, push.default tetap, tag/submodule tidak ikut, dan
        // refspec SELALU eksplisit src:dst sehingga remote.<x>.push
        // (refmap/force) tidak pernah dipakai.
        const overrides = [
            `remote.${remote}.mirror=false`,
            "push.default=simple",
            "push.followTags=false",
            "push.recurseSubmodules=no"
        ];

        const vcs = await runGit(repo, ["config", "--get", `remote.${remote}.vcs`])
            .then(r => r.stdout.trim(), () => "");

        if (vcs) {
            throw new Error(`Remote "${remote}" memakai helper (remote.${remote}.vcs); ditolak.`);
        }

        let refspec;

        if (args.branch) {

            refspec = assertSafeToken(args.branch, "branch");

            if (refspec.startsWith("+") && args.allowForce !== true) {
                throw new Error(
                    `Refspec force "${refspec}" ditolak. Nyatakan allowForce=true ` +
                    "secara eksplisit (tampil di kartu persetujuan) bila memang dimaksud."
                );
            }

            if (refspec.replace(/^\+/, "").startsWith(":") && args.allowDelete !== true) {
                throw new Error(
                    `Refspec penghapusan "${refspec}" ditolak. Nyatakan allowDelete=true ` +
                    "secara eksplisit (tampil di kartu persetujuan) bila memang dimaksud."
                );
            }

            if (!refspec.includes(":")) {
                const force = refspec.startsWith("+") ? "+" : "";
                const name = refspec.slice(force.length);
                refspec = `${force}${name}:${name}`;
            }

        } else {

            const current = await runGit(repo, ["symbolic-ref", "--short", "-q", "HEAD"])
                .then(r => r.stdout.trim(), () => "");

            if (!current) {
                throw new Error("HEAD terlepas (detached): sebutkan branch secara eksplisit.");
            }

            refspec = `HEAD:refs/heads/${assertSafeToken(current, "branch saat ini")}`;

        }

        // AUDIT4-002: URL push hasil resolusi (pushurl/url + insteadOf/
        // pushInsteadOf, semua nilai) wajib transport jaringan.
        const urls = (await runGit(repo, ["remote", "get-url", "--push", "--all", remote], undefined, overrides))
            .stdout.split(/\r?\n/).map(u => u.trim()).filter(Boolean);

        if (!urls.length) {
            throw new Error(`Remote "${remote}" tidak punya URL push.`);
        }

        const local = urls.filter(u => !isNetworkUrl(u));

        if (local.length) {
            throw new Error(
                `URL push remote "${remote}" bukan transport jaringan (https/ssh/git): ` +
                `${local.map(displayUrl).join(", ")}. Push ke jalur lokal/file:// ditolak ` +
                "(git menjalankan hook repo tujuan untuk transport lokal)."
            );
        }

        return { repo, remote, refspec, urls, overrides };

    }

    /** Argumen tampilan kartu persetujuan: sasaran nyata push ini. */
    async cardPreview(args = {}) {

        const t = await this.resolveTarget(args);

        return [
            { name: "push URL (resolved)", value: t.urls.map(displayUrl).join(" , ") },
            { name: "refspec (sent)", value: t.refspec }
        ];

    }

    async execute(context, args = {}) {

        try {

            const t = await this.resolveTarget(args);

            const gitArgs = ["push", "--no-follow-tags", "--recurse-submodules=no"];

            if (args.setUpstream === true) {
                gitArgs.push("-u");
            }

            gitArgs.push(t.remote, t.refspec);

            const result = await runGit(t.repo, gitArgs, PUSH_TIMEOUT_MS, t.overrides);

            return {
                success: true,
                data: {
                    repo: t.repo,
                    remote: t.remote,
                    branch: args.branch ?? null,
                    refspec: t.refspec,
                    pushUrls: t.urls.map(displayUrl),
                    output: (result.stdout + result.stderr).trim()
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

GitPushTool.isNetworkUrl = isNetworkUrl;
GitPushTool.displayUrl = displayUrl;

module.exports = GitPushTool;
