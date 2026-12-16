const {
    DEFAULT_NAV_TIMEOUT_MS,
    sessionNameOf,
    openSession,
    validateUrl,
    assertUrlAllowed,
    assertPageAllowed,
    activePage,
    describeTabs
} = require("./browserSession");

class BrowserOpenTool {

    constructor() {

        this.name = "browser_open";

        this.description =
            "Buka sesi browser Damar (konteks persisten Playwright " +
            "dengan profil KHUSUS Damar, terpisah dari browser " +
            "pribadi pengguna) dan tab pertama ke URL tujuan. Sesi " +
            "yang sudah terbuka dipakai ulang dan URL dibuka sebagai " +
            "tab baru. Bawaan headless; headed=true membuat jendela " +
            "terlihat agar pengguna bisa menonton atau mengambil " +
            "alih. Hanya URL http/https.";

        this.parameters = {
            url: {
                type: "string",
                description: "URL awal (http/https) yang dibuka."
            },
            session: {
                type: "string",
                description: "Nama sesi. Bawaan \"default\". Satu sesi bernama per konteks."
            },
            headed: {
                type: "boolean",
                description: "true = jendela browser terlihat (headed). Bawaan false (headless)."
            },
            executablePath: {
                type: "string",
                description: "Lanjutan/setup: path biner Chromium yang dipakai. Bawaan dari env DAMAR_BROWSER_EXECUTABLE atau Chromium bawaan Playwright."
            },
            launchArgs: {
                type: "array",
                description: "Lanjutan/setup: argumen tambahan peluncuran Chromium, misalnya [\"--no-sandbox\"]."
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
            const name = sessionNameOf(args);

            const { session, reused } = await openSession(context, name, {
                headless: args.headed === true ? false : undefined,
                executablePath: args.executablePath,
                launchArgs: args.launchArgs
            });

            let page;

            if (reused) {

                page = await session.context.newPage();
                session.activeIndex =
                    session.context.pages().indexOf(page);

            } else {

                const pages = session.context.pages();
                page = pages.length > 0
                    ? pages[0]
                    : await session.context.newPage();
                session.activeIndex =
                    session.context.pages().indexOf(page);

            }

            await page.goto(url, {
                timeout: DEFAULT_NAV_TIMEOUT_MS
            });

            await assertPageAllowed(page);

            return {
                success: true,
                data: {
                    session: name,
                    reused,
                    headless: session.headless,
                    profileDir: session.profileDir,
                    url: page.url(),
                    title: await page.title().catch(() => ""),
                    tabs: await describeTabs(session)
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

module.exports = BrowserOpenTool;
