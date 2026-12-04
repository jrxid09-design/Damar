const {
    DEFAULT_NAV_TIMEOUT_MS,
    sessionNameOf,
    getSession,
    validateUrl,
    assertUrlAllowed,
    assertPageAllowed,
    livePages,
    describeTabs
} = require("./browserSession");

class BrowserTabsTool {

    constructor() {

        this.name = "browser_tabs";

        this.description =
            "Kelola tab pada sesi browser Damar. action=list: daftar " +
            "tab (indeks, URL, judul, mana yang aktif). action=new: " +
            "buka tab baru (opsional langsung ke URL) dan jadikan " +
            "aktif. action=switch: jadikan tab berindeks tertentu " +
            "aktif. action=close: tutup tab berindeks tertentu " +
            "(bawaan: tab aktif).";

        this.parameters = {
            action: {
                type: "string",
                description: "\"list\", \"new\", \"switch\", atau \"close\". Bawaan \"list\"."
            },
            session: {
                type: "string",
                description: "Nama sesi. Bawaan \"default\"."
            },
            index: {
                type: "number",
                description: "Indeks tab untuk action switch/close."
            },
            url: {
                type: "string",
                description: "Untuk action=new: URL (http/https) yang langsung dibuka di tab baru."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const session = getSession(sessionNameOf(args));
            const action = String(args.action || "list").toLowerCase();

            if (action === "list") {

                return {
                    success: true,
                    data: {
                        tabs: await describeTabs(session)
                    }
                };

            }

            if (action === "new") {

                const page = await session.context.newPage();

                if (args.url) {

                    await page.goto(await assertUrlAllowed(args.url), {
                        timeout: DEFAULT_NAV_TIMEOUT_MS
                    });

                    await assertPageAllowed(page);

                }

                session.activeIndex =
                    session.context.pages().indexOf(page);

                return {
                    success: true,
                    data: {
                        index: session.activeIndex,
                        url: page.url(),
                        tabs: await describeTabs(session)
                    }
                };

            }

            if (action === "switch") {

                const pages = livePages(session);
                const idx = Number(args.index);

                if (!Number.isInteger(idx)
                    || idx < 0
                    || idx >= pages.length) {
                    return {
                        success: false,
                        error: `Indeks tab ${args.index} di luar jangkauan (ada ${pages.length} tab).`
                    };
                }

                session.activeIndex = idx;

                await pages[idx].bringToFront().catch(() => {});

                return {
                    success: true,
                    data: {
                        activeIndex: idx,
                        url: pages[idx].url(),
                        title: await pages[idx].title().catch(() => "")
                    }
                };

            }

            if (action === "close") {

                const pages = livePages(session);
                const idx = args.index === undefined
                    ? session.activeIndex
                    : Number(args.index);

                if (!Number.isInteger(idx)
                    || idx < 0
                    || idx >= pages.length) {
                    return {
                        success: false,
                        error: `Indeks tab ${args.index} di luar jangkauan (ada ${pages.length} tab).`
                    };
                }

                await pages[idx].close();

                const remaining = livePages(session).length;

                if (session.activeIndex >= remaining) {

                    session.activeIndex = Math.max(0, remaining - 1);

                }

                return {
                    success: true,
                    data: {
                        closedIndex: idx,
                        tabs: await describeTabs(session)
                    }
                };

            }

            return {
                success: false,
                error: `Action "${action}" tidak dikenal. Pakai list/new/switch/close.`
            };

        } catch (err) {

            return {
                success: false,
                error: err.message
            };

        }

    }

}

module.exports = BrowserTabsTool;
