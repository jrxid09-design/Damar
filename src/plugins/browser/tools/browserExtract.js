const {
    MAX_EXTRACT_CHARS,
    sessionNameOf,
    getSession,
    pageAt,
    assertPageAllowed
} = require("./browserSession");

const MAX_LINKS = 200;

class BrowserExtractTool {

    constructor() {

        this.name = "browser_extract";

        // Reads the page of an existing session only; a session exists only after a gated browser_open.
        this.effectClass = "READ_EXTERNAL_STATE";

        this.description =
            "Baca isi halaman aktif sesi browser Damar: judul, teks " +
            "yang terbaca (innerText), dan daftar tautan (teks + " +
            "href absolut). Keluaran dibatasi (bawaan maks 50000 " +
            "karakter teks, flag truncated menyala bila terpotong; " +
            "tautan maks 200). Tool ini TIDAK membaca cookie, " +
            "localStorage, atau kredensial apa pun dari halaman. Batas: " +
            "hanya membaca sesi yang dibuka browser_open berkartu, dan " +
            "halaman di host terlarang (loopback, jaringan privat, " +
            "link-local/metadata, nama host lokal; termasuk hasil " +
            "redirect) tidak pernah dibaca karena navigasi ke sana " +
            "ditolak di open/navigate/tabs, di setiap permintaan http(s) " +
            "dan WebSocket halaman (DNS rebinding tidak tertutup penuh).";

        this.parameters = {
            session: {
                type: "string",
                description: "Nama sesi. Bawaan \"default\"."
            },
            tab: {
                type: "number",
                description: "Indeks tab. Bawaan: tab aktif."
            },
            maxChars: {
                type: "number",
                description: "Batas karakter teks yang dikembalikan (maks 50000). Bawaan 50000."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const session = getSession(sessionNameOf(args));
            const page = pageAt(session, args.tab);

            // AUDIT3-008: isi halaman di host terlarang (mis. hasil redirect) tidak pernah dibaca.
            await assertPageAllowed(page);

            let limit = Number(args.maxChars) || MAX_EXTRACT_CHARS;

            if (limit > MAX_EXTRACT_CHARS) {

                limit = MAX_EXTRACT_CHARS;

            }

            if (limit < 0) {

                limit = 0;

            }

            const raw = await page.evaluate(() => {

                const links = [];

                const anchors =
                    document.querySelectorAll("a[href]");

                for (const anchor of anchors) {

                    links.push({
                        text: (anchor.innerText || "")
                            .trim()
                            .slice(0, 200),
                        href: anchor.href
                    });

                }

                return {
                    title: document.title,
                    url: window.location.href,
                    text: document.body
                        ? document.body.innerText
                        : "",
                    links
                };

            });

            const truncated = raw.text.length > limit;

            return {
                success: true,
                data: {
                    title: raw.title,
                    url: raw.url,
                    text: truncated
                        ? raw.text.slice(0, limit)
                        : raw.text,
                    textLength: raw.text.length,
                    truncated,
                    links: raw.links.slice(0, MAX_LINKS),
                    linkCount: raw.links.length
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

module.exports = BrowserExtractTool;
