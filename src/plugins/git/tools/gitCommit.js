const {
    assertSafeToken,
    ensureRepo,
    runGit
} = require("./gitRunner");

class GitCommitTool {

    constructor() {

        this.name = "git_commit";

        this.description =
            "OPERASI TULIS BERGERBANG: membuat commit git. Tool ini " +
            "hanya boleh dipanggil bila sudah ada persetujuan eksplisit " +
            "Owner lewat jalur aksi kanonis Damar (Authority Gate); " +
            "tanpa persetujuan itu, jangan panggil tool ini. Wajib " +
            "menyebutkan 'files' yang di-stage atau all=true secara " +
            "sadar — tidak ada staging diam-diam.";

        this.parameters = {
            repo: {
                type: "string",
                description: "Path folder repo git."
            },
            message: {
                type: "string",
                description: "Pesan commit (wajib, tidak boleh kosong)."
            },
            files: {
                type: "array",
                description: "Daftar path (relatif terhadap repo) yang di-stage sebelum commit."
            },
            all: {
                type: "boolean",
                description: "True untuk men-stage semua perubahan (git add -A). Dipakai hanya bila 'files' tidak diberikan."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const repo = await ensureRepo(args.repo);

            if (!args.message || String(args.message).trim() === "") {
                return {
                    success: false,
                    error: "Parameter 'message' wajib diisi."
                };
            }

            const hasFiles = Array.isArray(args.files) && args.files.length > 0;

            if (!hasFiles && args.all !== true) {
                return {
                    success: false,
                    error: "Sebutkan 'files' yang di-stage atau set all=true; " +
                        "commit tanpa cakupan staging yang eksplisit ditolak."
                };
            }

            if (hasFiles) {

                const paths = args.files.map(f => assertSafeToken(f, "files"));

                await runGit(repo, ["add", "--", ...paths]);

            } else {

                await runGit(repo, ["add", "-A"]);

            }

            await runGit(repo, ["commit", "-m", String(args.message)]);

            const head = await runGit(repo, ["rev-parse", "HEAD"]);

            return {
                success: true,
                data: {
                    repo,
                    commit: head.stdout.trim(),
                    message: String(args.message),
                    staged: hasFiles ? args.files : "all"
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

module.exports = GitCommitTool;
