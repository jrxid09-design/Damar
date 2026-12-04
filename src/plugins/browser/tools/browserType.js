const {
    DEFAULT_NAV_TIMEOUT_MS,
    sessionNameOf,
    getSession,
    pageAt,
    assertPageAllowed
} = require("./browserSession");

class BrowserTypeTool {

    constructor() {

        this.name = "browser_type";

        this.description =
            "Isi field formulir pada halaman aktif sesi browser " +
            "Damar. Tandai sensitive=true bila isian adalah data " +
            "pribadi (nama, alamat, nomor telepon, kredensial, data " +
            "pembayaran, dsb): isian sensitif WAJIB persetujuan " +
            "Owner lewat jalur aksi kanonis Damar sebelum tool ini " +
            "dipanggil, dan nilainya tidak pernah dikembalikan ke " +
            "hasil tool. Mengirim formulir (submit) adalah tindakan " +
            "berdampak yang juga wajib persetujuan Owner.";

        this.parameters = {
            selector: {
                type: "string",
                description: "Selector CSS field yang diisi."
            },
            text: {
                type: "string",
                description: "Teks yang diisikan ke field."
            },
            sensitive: {
                type: "boolean",
                description: "true bila teks adalah data pribadi. Memicu kewajiban persetujuan Owner (lihat deskripsi tool)."
            },
            clear: {
                type: "boolean",
                description: "true = ganti isi field (fill). false = ketik menambahkan di akhir. Bawaan true."
            },
            pressEnter: {
                type: "boolean",
                description: "Tekan Enter sesudah mengisi. Bawaan false."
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

            if (!args.selector) {
                return {
                    success: false,
                    error: "Parameter 'selector' wajib diisi."
                };
            }

            if (typeof args.text !== "string") {
                return {
                    success: false,
                    error: "Parameter 'text' wajib diisi (string)."
                };
            }

            const session = getSession(sessionNameOf(args));
            const page = pageAt(session, args.tab);
            const selector = String(args.selector);

            if (args.clear === false) {

                await page.click(selector, {
                    timeout: DEFAULT_NAV_TIMEOUT_MS
                });
                await page.type(selector, args.text, {
                    timeout: DEFAULT_NAV_TIMEOUT_MS
                });

            } else {

                await page.fill(selector, args.text, {
                    timeout: DEFAULT_NAV_TIMEOUT_MS
                });

            }

            if (args.pressEnter === true) {

                await page.press(selector, "Enter");

                // Enter yang mengirim formulir: tunggu DOM halaman hasil siap.
                await page.waitForLoadState("domcontentloaded", {
                    timeout: DEFAULT_NAV_TIMEOUT_MS
                }).catch(() => {});

                await assertPageAllowed(page);

            }

            return {
                success: true,
                data: {
                    selector,
                    filled: true,
                    sensitive: args.sensitive === true,
                    length: args.text.length,
                    url: page.url()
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

module.exports = BrowserTypeTool;
