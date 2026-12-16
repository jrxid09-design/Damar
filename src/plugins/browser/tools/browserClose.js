const {
    sessionNameOf,
    closeSession,
    closeAllSessions
} = require("./browserSession");

class BrowserCloseTool {

    constructor() {

        this.name = "browser_close";

        this.description =
            "Tutup sesi browser Damar beserta semua tabnya (konteks " +
            "persisten ditutup; profil khusus Damar tetap tersimpan " +
            "di folder data Damar untuk sesi berikutnya). Dengan " +
            "all=true, semua sesi yang terbuka ditutup.";

        this.parameters = {
            session: {
                type: "string",
                description: "Nama sesi yang ditutup. Bawaan \"default\"."
            },
            all: {
                type: "boolean",
                description: "true = tutup SEMUA sesi browser yang terbuka. Bawaan false."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            if (args.all === true) {

                const count = await closeAllSessions();

                return {
                    success: true,
                    data: { closedSessions: count }
                };

            }

            const name = sessionNameOf(args);
            const closed = await closeSession(name);

            return {
                success: true,
                data: {
                    session: name,
                    closed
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

module.exports = BrowserCloseTool;
