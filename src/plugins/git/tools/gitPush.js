const {
    PUSH_TIMEOUT_MS,
    assertSafeToken,
    ensureRepo,
    runGit
} = require("./gitRunner");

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
                description: "Nama remote yang sudah terdaftar di repo (git remote). Bawaan \"origin\". URL atau jalur ditolak."
            },
            branch: {
                type: "string",
                description: "Nama branch yang didorong. Kosongkan untuk branch saat ini (perilaku bawaan git push)."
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

    async execute(context, args = {}) {

        try {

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

            const gitArgs = ["push"];

            if (args.setUpstream === true) {
                gitArgs.push("-u");
            }

            gitArgs.push(remote);

            if (args.branch) {

                const refspec = assertSafeToken(args.branch, "branch");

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

                gitArgs.push(refspec);

            }

            const result = await runGit(repo, gitArgs, PUSH_TIMEOUT_MS);

            return {
                success: true,
                data: {
                    repo,
                    remote,
                    branch: args.branch ?? null,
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

module.exports = GitPushTool;
