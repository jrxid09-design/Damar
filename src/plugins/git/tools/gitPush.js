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
                description: "Nama remote. Bawaan \"origin\"."
            },
            branch: {
                type: "string",
                description: "Nama branch yang didorong. Kosongkan untuk branch saat ini (perilaku bawaan git push)."
            },
            setUpstream: {
                type: "boolean",
                description: "True untuk menambahkan -u (tetapkan upstream). Bawaan false."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const repo = await ensureRepo(args.repo);

            const remote = args.remote
                ? assertSafeToken(args.remote, "remote")
                : "origin";

            const gitArgs = ["push"];

            if (args.setUpstream === true) {
                gitArgs.push("-u");
            }

            gitArgs.push(remote);

            if (args.branch) {
                gitArgs.push(assertSafeToken(args.branch, "branch"));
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
