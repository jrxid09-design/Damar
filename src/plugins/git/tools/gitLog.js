const { assertSafeToken, ensureRepo, runGit } = require("./gitRunner");

class GitLogTool {

    constructor() {

        this.name = "git_log";

        // Efek dinyatakan (dibaca gerbang efek ToolRegistry): hanya membaca state lokal.
        this.effectClass = "READ_LOCAL_STATE";

        this.description =
            "Riwayat commit repo git (read-only): hash, penulis, tanggal, " +
            "dan subjek, terstruktur per commit. Jumlah dibatasi 1-100.";

        this.parameters = {
            repo: {
                type: "string",
                description: "Path folder repo git."
            },
            count: {
                type: "number",
                description: "Jumlah commit terakhir (1-100). Bawaan 20."
            },
            ref: {
                type: "string",
                description: "Ref titik awal, misalnya \"HEAD\" atau nama branch. Bawaan HEAD."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const repo = await ensureRepo(args.repo);

            const count = Math.min(
                Math.max(Math.trunc(args.count ?? 20) || 20, 1),
                100
            );

            const ref = args.ref
                ? assertSafeToken(args.ref, "ref")
                : "HEAD";

            const format = "%H%x1f%an%x1f%ad%x1f%s%x1e";

            const { stdout } = await runGit(repo, [
                "log",
                `-n${count}`,
                `--pretty=format:${format}`,
                "--date=iso-strict",
                ref
            ]);

            const commits = stdout
                .split("\x1e")
                .map(row => row.trim())
                .filter(row => row.length > 0)
                .map(row => {

                    const [hash, author, date, subject] = row.split("\x1f");

                    return { hash, author, date, subject };

                });

            return {
                success: true,
                data: {
                    repo,
                    ref,
                    count: commits.length,
                    commits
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

module.exports = GitLogTool;
