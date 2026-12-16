const { ensureRepo, runGit } = require("./gitRunner");

class GitStatusTool {

    constructor() {

        this.name = "git_status";

        // Efek dinyatakan (dibaca gerbang efek ToolRegistry): hanya membaca state lokal.
        this.effectClass = "READ_LOCAL_STATE";

        this.description =
            "Status repo git (read-only): branch saat ini dan daftar " +
            "perubahan terstruktur dari `git status --porcelain`, tanpa " +
            "melewati shell.";

        this.parameters = {
            repo: {
                type: "string",
                description: "Path folder repo git."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const repo = await ensureRepo(args.repo);

            const { stdout } = await runGit(repo, [
                "status", "--porcelain=v1", "--branch"
            ]);

            let branch = null;
            const changes = [];

            for (const line of stdout.split("\n")) {

                if (line.startsWith("## ")) {
                    branch = line.slice(3).trim();
                    continue;
                }

                if (line.length < 4) continue;

                changes.push({
                    index: line[0],
                    worktree: line[1],
                    path: line.slice(3)
                });

            }

            return {
                success: true,
                data: {
                    repo,
                    branch,
                    clean: changes.length === 0,
                    changeCount: changes.length,
                    changes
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

module.exports = GitStatusTool;
