const {
    DEFAULT_NAV_TIMEOUT_MS,
    sessionNameOf,
    getSession,
    pageAt,
    assertPageAllowed
} = require("./browserSession");

class BrowserClickTool {

    constructor() {

        this.name = "browser_click";

        this.description =
            "Klik elemen pada halaman aktif sesi browser Damar, " +
            "berdasarkan selector CSS atau teks yang terlihat. " +
            "PERHATIAN Gate: klik yang memicu tindakan berdampak " +
            "(login, pembelian, posting, pengiriman formulir) wajib " +
            "persetujuan Owner lewat jalur aksi kanonis Damar; tool " +
            "ini tidak menyediakan jalan pintas persetujuan.";

        this.parameters = {
            selector: {
                type: "string",
                description: "Selector CSS elemen yang diklik. Isi salah satu: selector atau text."
            },
            text: {
                type: "string",
                description: "Teks terlihat dari elemen yang diklik (misalnya label tombol/tautan)."
            },
            session: {
                type: "string",
                description: "Nama sesi. Bawaan \"default\"."
            },
            tab: {
                type: "number",
                description: "Indeks tab. Bawaan: tab aktif."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            if (!args.selector && !args.text) {
                return {
                    success: false,
                    error: "Isi parameter 'selector' atau 'text'."
                };
            }

            const session = getSession(sessionNameOf(args));
            const page = pageAt(session, args.tab);

            if (args.selector) {

                await page.click(String(args.selector), {
                    timeout: DEFAULT_NAV_TIMEOUT_MS
                });

            } else {

                await page
                    .getByText(String(args.text), { exact: false })
                    .first()
                    .click({ timeout: DEFAULT_NAV_TIMEOUT_MS });

            }

            // Klik yang memicu navigasi: tunggu DOM halaman baru siap agar
            // browser_extract berikutnya tidak membaca dokumen kosong.
            await page.waitForLoadState("domcontentloaded", {
                timeout: DEFAULT_NAV_TIMEOUT_MS
            }).catch(() => {});

            await assertPageAllowed(page);

            return {
                success: true,
                data: {
                    clicked: args.selector || args.text,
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

module.exports = BrowserClickTool;
