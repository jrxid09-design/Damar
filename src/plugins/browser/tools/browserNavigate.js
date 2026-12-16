const {
    DEFAULT_NAV_TIMEOUT_MS,
    sessionNameOf,
    getSession,
    validateUrl,
    assertUrlAllowed,
    assertPageAllowed,
    pageAt
} = require("./browserSession");

class BrowserNavigateTool {

    constructor() {

        this.name = "browser_navigate";

        this.description =
            "Arahkan tab aktif (atau tab berindeks tertentu) pada " +
            "sesi browser Damar ke URL baru. Hanya http/https; " +
            "timeout navigasi bawaan 30 detik.";

        this.parameters = {
            url: {
                type: "string",
                description: "URL tujuan (http/https)."
            },
            session: {
                type: "string",
                description: "Nama sesi. Bawaan \"default\"."
            },
            tab: {
                type: "number",
                description: "Indeks tab yang diarahkan. Bawaan: tab aktif."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            if (!args.url) {
                return {
                    success: false,
                    error: "Parameter 'url' wajib diisi."
                };
            }

            const url = await assertUrlAllowed(args.url);
            const session = getSession(sessionNameOf(args));
            const page = pageAt(session, args.tab);

            await page.goto(url, {
                timeout: DEFAULT_NAV_TIMEOUT_MS
            });

            await assertPageAllowed(page);

            return {
                success: true,
                data: {
                    url: page.url(),
                    title: await page.title().catch(() => "")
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

module.exports = BrowserNavigateTool;
