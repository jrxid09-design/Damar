/**
 * Plugin Mata Dewa — tool LLM di jalur Tool Intelligence Damar.
 *
 * Tool di sini bersifat READ-ONLY (query/inspect). Tool yang menulis state
 * (watch create/remove, asset import) sengaja TIDAK diekspos ke LLM — mereka
 * mengalir lewat Action Intent → Authority → Actuation → Verification agar
 * tidak ada bypass otoritas dari jalur percakapan.
 */

const mataDewa = require("../../mataDewa");
const { executeDaemonAction, CAPABILITY_FAMILIES } = require("../../mataDewa/actions/executors");

class BaseTool {
    constructor(metadata = {}) {
        this.metadata = metadata;
    }
    async run(args = {}) {
        try {
            const result = await this.execute(args);
            return { ok: true, ...result };
        }
        catch (error) {
            return { ok: false, error: error.message };
        }
    }
}

function service() {
    return mataDewa.getService();
}

class MataDewaStatusTool extends BaseTool {
    constructor() {
        super({
            name: "mataDewa_status",
            description: "Status daemon spasial Mata Dewa saja: mode, provider, watch, alert (read-only). BUKAN data lapisan live; untuk gempa/CCTV/lapisan live pakai mataDewa_feed.",
            parameters: {}
        });
    }
    async execute() {
        const s = service();
        return { status: s.status() };
    }
}

// Live layer data lives in Core's Mata Dewa feeds (the same source Presence
// and Control draw), not in the spatial daemon above. One call returns the
// enabled layers plus the freshest earthquake items (BMKG first, USGS
// backfill) with honest state/error per feed, so Damar can operate this
// organ directly instead of reporting the daemon's ZERO as "no data".
class MataDewaFeedTool extends BaseTool {
    constructor() {
        super({
            name: "mataDewa_feed",
            description: "Data live Mata Dewa dari Core sendiri: lapisan aktif, sumber CCTV, dan gempa segar BMKG+USGS beserta state/error tiap feed (read-only). Pakai ini untuk demo/laporan Mata Dewa.",
            parameters: {}
        });
    }
    async execute() {
        const base = "http://127.0.0.1:29623";
        const rec = await fetch(base + "/api/r9/control/session-recover", {
            method: "POST",
            headers: { Origin: base, "x-damar-control-recover": "1", "sec-fetch-site": "same-origin" }
        });
        const token = (await rec.json().catch(() => null))?.data?.owner;
        if (!token) return { error: "CORE_SESSION_RECOVER_FAILED", http: rec.status };
        const get = async (p) => {
            const r = await fetch(base + p, { headers: { Authorization: "Bearer " + token } });
            const j = await r.json().catch(() => null);
            return { http: r.status, data: j?.data ?? null, error: j?.error ?? null };
        };
        const [status, bmkg, usgs] = await Promise.all([
            get("/api/r9/mata-dewa/status"),
            get("/api/r9/mata-dewa/feeds/bmkgEarthquakes"),
            get("/api/r9/mata-dewa/feeds/earthquakes")
        ]);
        const feedView = (f) => {
            const r = f.data?.results?.[0] || {};
            return {
                http: f.http, state: r.state || null, error: r.error || f.error || null,
                fetchedAt: r.fetchedAt || null, ageSec: r.ageSec ?? null, count: r.count ?? 0,
                items: (r.items || []).slice(0, 5)
            };
        };
        const d = status.data || {};
        return {
            consent: d.consent ?? null,
            lapisanAktif: (d.feeds || []).filter(f => f.enabled).map(f => f.id),
            cctvSources: d.cctv?.sources || [],
            areas: (d.areas || []).length,
            watchPoints: (d.watchPoints || []).length,
            gempaBMKG: feedView(bmkg),
            gempaUSGS: feedView(usgs)
        };
    }
}

class MataDewaHazardQueryTool extends BaseTool {
    constructor() {
        super({
            name: "mataDewa_hazard_query",
            description: "Query bahaya/observasi spasial di sekitar titik (lat, lon, radiusM). Membedakan 'tidak ada data' dari 'tidak terjadi apa-apa'.",
            parameters: {
                lat: { type: "number", required: true },
                lon: { type: "number", required: true },
                radiusM: { type: "number", required: false }
            }
        });
    }
    async execute(args) {
        return executeDaemonAction(CAPABILITY_FAMILIES.HAZARD_QUERY, args, service());
    }
}

class MataDewaTimelineQueryTool extends BaseTool {
    constructor() {
        super({
            name: "mataDewa_timeline_query",
            description: "Riwayat spasial terbatas di sekitar titik: apa yang berubah, apakah ini sudah ada sebelumnya.",
            parameters: {
                lat: { type: "number", required: true },
                lon: { type: "number", required: true },
                radiusM: { type: "number", required: false }
            }
        });
    }
    async execute(args) {
        return executeDaemonAction(CAPABILITY_FAMILIES.TIMELINE_QUERY, args, service());
    }
}

class MataDewaProvidersTool extends BaseTool {
    constructor() {
        super({
            name: "mataDewa_providers",
            description: "Daftar provider spasial + ketersediaan/kelas akses mereka (read-only).",
            parameters: {}
        });
    }
    async execute() {
        return { providers: service().registry.listProviders() };
    }
}

class MataDewaAssetsNearTool extends BaseTool {
    constructor() {
        super({
            name: "mataDewa_assets_near",
            description: "Aset terpantau dekat titik (read-only). Data privat tidak pernah diekspos keluar jalur ini.",
            parameters: {
                lat: { type: "number", required: true },
                lon: { type: "number", required: true },
                radiusM: { type: "number", required: false }
            }
        });
    }
    async execute(args) {
        const s = service();
        const hits = s.assetRegistry.near({ lat: Number(args.lat), lon: Number(args.lon) }, Number(args.radiusM ?? 25000));
        return { assets: hits.map(h => ({ id: h.asset.id, type: h.asset.type, distanceM: Math.round(h.distanceM) })) };
    }
}

module.exports = [
    new MataDewaFeedTool(),
    new MataDewaStatusTool(),
    new MataDewaHazardQueryTool(),
    new MataDewaTimelineQueryTool(),
    new MataDewaProvidersTool(),
    new MataDewaAssetsNearTool()
];
