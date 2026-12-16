const { assertSafeToken, ensureRepo, runGit } = require("./gitRunner");

class GitDiffTool {

    constructor() {

        this.name = "git_diff";

        // Efek dinyatakan (dibaca gerbang efek ToolRegistry): hanya membaca state lokal.
        this.effectClass = "READ_LOCAL_STATE";

        this.description =
            "Diff repo git (read-only): ringkasan --stat plus teks diff " +
            "yang dibatasi ukurannya. staged=true untuk diff area staging " +
            "(--cached); path membatasi ke satu berkas/folder.";

        this.parameters = {
            repo: {
                type: "string",
                description: "Path folder repo git."
            },
            staged: {
                type: "boolean",
                description: "True untuk melihat diff yang sudah di-stage. Bawaan false."
            },
            path: {
                type: "string",
                description: "Batasi diff ke path ini (relatif terhadap repo)."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const repo = await ensureRepo(args.repo);

            const base = ["diff"];
            if (args.staged === true) base.push("--cached");

            const tail = [];

            if (args.path) {
                tail.push("--", assertSafeToken(args.path, "path"));
            }

            const stat = await runGit(repo, [...base, "--stat", ...tail]);
            const full = await runGit(repo, [...base, ...tail]);

            return {
                success: true,
                data: {
                    repo,
                    staged: args.staged === true,
                    stat: stat.stdout.trim(),
                    diff: full.stdout,
                    truncated: full.stdoutTruncated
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

module.exports = GitDiffTool;
