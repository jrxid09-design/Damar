/**
 * AUTHORITY STORE — memory & sqlite backends, semantik identik.
 *
 * KONTRAK ATOMIK (§H):
 *   - issueRootGrantAtomic()  : verifikasi ratifikasi (APPROVED, digest,
 *     revision, belum dikonsumsi) + tulis capability + konsumsi ratifikasi
 *     (one-shot) + append event dalam SATU unit.
 *   - delegateGrantAtomic()   : revalidasi parent + reservasi budget
 *     delegable parent + tulis child + append event dalam SATU unit.
 *   - consumeExecutionAtomic(): revalidasi penuh (exists/ACTIVE/generation/
 *     notBefore/expiry/budget) DI DALAM operasi atomik yang sama dengan
 *     penulisan ledger (anti-TOCTOU), lalu transisi EXHAUSTED + event.
 *
 * Kegagalan di langkah mana pun = ROLLBACK; tidak ada state otoritas
 * yang hidup setengah. Backend memory memakai snapshot-rollback sehingga
 * semantiknya identik dengan SQLite BEGIN IMMEDIATE ... COMMIT/ROLLBACK.
 */

const crypto = require("node:crypto");
const uuid = () => crypto.randomUUID();

function normalizeCapabilityPayload(payload) {
    if (typeof payload === "string") {
        return JSON.parse(payload);
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        return JSON.parse(JSON.stringify(payload));
    }
    throw new TypeError("Capability payload harus JSON object atau JSON string");
}

function cloneCapabilityPayload(payload) {
    return JSON.parse(JSON.stringify(payload));
}

/* ------------------------------------------------------------------ */
/* VALIDATOR BERSAMA — dipakai kedua backend agar kontrak identik.      */
/* ------------------------------------------------------------------ */

const TERMINAL_NO_RESURRECT = Object.freeze({
    REVOKED: "CAP_REVOKED",
    EXPIRED: "CAP_EXPIRED",
    EXHAUSTED: "CAP_EXHAUSTED"
});

/**
 * Capability tool bawaan Damar (`damar.ws.*`, `damar.tool.*`) TIDAK pernah
 * terkunci permanen oleh TERMINAL_NO_RESURRECT (keputusan Owner 2026-12-04):
 * persetujuan owner selalu bisa membuka jalan kembali.
 */
function isBuiltinToolCapability(capabilityId) {
    return typeof capabilityId === "string" &&
        /^(?:damar\.ws\.|damar\.tool\.)/.test(capabilityId);
}

/**
 * Evaluasi konsumsi eksekusi (pure). Dipanggil DI DALAM bagian atomik
 * oleh kedua backend. maxExecutions null/undefined = unlimited.
 *
 * KONSERVASI ANGGARAN POHON (§budget-conservation): kapasitas eksekusi
 * sebuah node = maxExecutions - used - outstandingChildReservations;
 * reservasi anak MENGECAK kapasitas eksekusi node itu sendiri.
 */
function evaluateConsumption({ capEntry, used, currentGeneration, nowMs,
                               outstandingReservations = 0 }) {
    if (!capEntry) {
        return { ok: false, reasonCode: "CAP_NOT_FOUND" };
    }
    if (Number.isFinite(currentGeneration) &&
        capEntry.generation !== currentGeneration) {
        return { ok: false, reasonCode: "CAP_GENERATION_STALE" };
    }
    switch (capEntry.status) {
        case "SUSPENDED": return { ok: false, reasonCode: "CAP_INACTIVE" };
        case "REVOKED":   return { ok: false, reasonCode: "CAP_REVOKED" };
        case "EXHAUSTED": return { ok: false, reasonCode: "CAP_EXHAUSTED" };
        case "EXPIRED":   return { ok: false, reasonCode: "CAP_EXPIRED" };
        case "ACTIVE": break;
        default: return { ok: false, reasonCode: "CAP_INACTIVE" };
    }

    const payload = capEntry.payload ?? {};
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();

    if (payload.notBefore) {
        const nb = Date.parse(payload.notBefore);
        if (Number.isNaN(nb)) {
            return { ok: false, reasonCode: "CAP_MALFORMED",
                     detail: "notBefore bukan waktu valid" };
        }
        if (now < nb) return { ok: false, reasonCode: "CAP_INACTIVE" };
    }
    if (payload.expiresAt) {
        const ex = Date.parse(payload.expiresAt);
        if (Number.isNaN(ex)) {
            return { ok: false, reasonCode: "CAP_MALFORMED",
                     detail: "expiresAt bukan waktu valid" };
        }
        if (now > ex) return { ok: false, reasonCode: "CAP_EXPIRED" };
    }

    const max = payload.maxExecutions;
    if (typeof max === "number" &&
        used + Math.max(0, outstandingReservations) >= max) {
        return { ok: false, reasonCode: "CAP_EXHAUSTED", used };
    }
    return { ok: true };
}

/** Terminal state tidak boleh ditimpa menjadi hidup lagi (§F), kecuali tool bawaan Damar. */
function terminalResurrectionConflict(existingStatus, capabilityId = null) {
    if (isBuiltinToolCapability(capabilityId)) {
        return null;
    }
    if (existingStatus in TERMINAL_NO_RESURRECT) {
        return {
            ok: false,
            reasonCode: TERMINAL_NO_RESURRECT[existingStatus],
            detail:
                `capability_id sudah terminal (${existingStatus}); ` +
                "reissue wajib capabilityId + ratifikasi owner yang baru"
        };
    }
    if (existingStatus) {
        return {
            ok: false,
            reasonCode: "CAP_MALFORMED",
            detail: `capability_id sudah terpakai (${existingStatus})`
        };
    }
    return null;
}

function consumptionEvent(capabilityId, at, used, consumptionId) {
    return {
        eventId: uuid(), type: "CAPABILITY_CONSUMED",
        capability_id: capabilityId, actor: "registry", at,
        payload: { used, consumptionId }
    };
}

/* ------------------------------------------------------------------ */
/* MEMORY BACKEND                                                       */
/* ------------------------------------------------------------------ */

function createMemoryAuthorityStore() {
    const caps = new Map();      // id -> {status,payload}
    const events = [];
    const consumption = [];      // {consumption_id,capability_id,at}
    const generations = new Map();
    const ratifications = new Map();
    const proposals = new Map();
    const delegationReservations = new Map(); // childId -> {parent,amount,at}

    // Satu operasi atomik memory pada satu waktu — mencegah interleave
    // consume vs delegate pada await point di dalam composite.
    let opChain = Promise.resolve();
    function serialize(work) {
        const next = opChain.then(work);
        opChain = next.then(() => {}, () => {});
        return next;
    }

    function reservationsFor(parentCapabilityId) {
        let sum = 0;
        for (const v of delegationReservations.values()) {
            if (v.parent === parentCapabilityId) sum += v.amount;
        }
        return sum;
    }

    function usedFor(capabilityId) {
        return consumption.filter(
            c => c.capability_id === capabilityId).length;
    }

    /**
     * Validasi konservasi terhadap SEMUA leluhur finite sampai root
     * (§budget-conservation), dipakai dalam bagian atomik.
     *
     * Reservasi bersarang TIDAK dibebankan ulang ke leluhur (budget
     * child sudah terpotong dari parent saat child dibuat); yang
     * dicek adalah INVARIAN konservasi tiap simpul:
     *   used(node) + outstandingReservations(node) <= maxExecutions(node)
     * Pelanggaran = state korup/tamper -> delegasi ditolak.
     */
    function ancestorIntegrityViolation(startCapabilityId) {
        let cursor = startCapabilityId;
        let hops = 0;
        while (cursor && hops++ < 64) {
            const entry = caps.get(cursor) ?? null;
            if (!entry) break;
            const max = entry.payload?.maxExecutions;
            if (typeof max === "number") {
                const used = usedFor(cursor);
                const reserved = reservationsFor(cursor);
                if (used + reserved > max) {
                    return { ok: false,
                             reasonCode: "CAP_DELEGATION_BUDGET_EXHAUSTED",
                             detail:
                                 `inkonservasi anggaran pada '${cursor}': ` +
                                 `terpakai ${used} + reservasi ${reserved} ` +
                                 `> ${max}` };
                }
            }
            cursor = entry.payload?.parentCapabilityId ?? null;
        }
        return null;
    }

    const api = {
        backend: "memory",

        async upsertCapability(id, status, generation, payload) {
            caps.set(id, {
                status,
                generation,
                payload: normalizeCapabilityPayload(payload)
            });
        },
        async getCapability(id) {
            const cap = caps.get(id);
            if (!cap) return null;
            return {
                status: cap.status,
                generation: cap.generation,
                payload: cloneCapabilityPayload(cap.payload)
            };
        },
        async listCapabilitiesBySubject(subject) {
            return [...caps.entries()]
                .filter(([, v]) => v.payload?.subject === subject)
                .map(([capability_id, v]) => ({ capability_id, ...v }));
        },

        async appendEvent(e) {
            events.push(Object.freeze({ ...e }));
        },
        async listEvents(capabilityId) {
            return events.filter(e => e.capability_id === capabilityId);
        },

        async countConsumption(capabilityId) {
            return consumption.filter(c => c.capability_id === capabilityId)
                .length;
        },

        async getGeneration(subject) {
            return generations.get(subject) ?? 0;
        },
        async bumpGeneration(subject, at) {
            const g = (generations.get(subject) ?? 0) + 1;
            generations.set(subject, g);
            void at;
            return g;
        },

        async upsertRatification(r) {
            ratifications.set(r.ratificationId,
                JSON.parse(JSON.stringify(r)));
        },
        async getRatification(rid) {
            const r = ratifications.get(rid);
            return r ? JSON.parse(JSON.stringify(r)) : null;
        },

        async upsertProposal(p) { proposals.set(p.proposalId, p); },
        async findRatificationByProposal(pid) {
            for (const r of ratifications.values()) {
                if (r.proposalId === pid) return JSON.parse(JSON.stringify(r));
            }
            return null;
        },
        async getProposal(pid) { return proposals.get(pid) ?? null; },

        async getDelegationReservations(parentCapabilityId) {
            return [...delegationReservations.entries()]
                .filter(([, v]) => v.parent === parentCapabilityId)
                .map(([child, v]) => ({ childCapabilityId: child, ...v }));
        },

        /**
         * ATOMIK: ratifikasi one-shot + grant + event.
         * Memory atomic-by-construction (sinkron antara await);
         * snapshot rollback bila langkah mana pun gagal.
         */
        async _issueRootGrantMethodImpl({ capabilityId, status, generation,
                                     payload, ratificationId,
                                     expectProposalDigest,
                                     expectProposalRevision,
                                     expectApprovedAuthorityDigest,
                                     events }) {
            const prevCap = caps.get(capabilityId) ?? null;
            const prevRat = ratifications.get(ratificationId) ?? null;
            const eventsMark = events.length;

            try {
                const r = prevRat;
                if (!r || r.decision !== "APPROVED") {
                    return { ok: false,
                             reasonCode: "CAP_RATIFICATION_REQUIRED",
                             detail: "ratifikasi APPROVED tidak ditemukan" };
                }
                if (r.consumedAt) {
                    return { ok: false,
                             reasonCode: "CAP_RATIFICATION_CONSUMED",
                             detail: "ratifikasi sudah dikonsumsi " +
                                     "(satu APPROVED = satu root grant)" };
                }
                if (r.proposalDigest !== expectProposalDigest ||
                    (r.proposalRevision ?? 1) !==
                        (expectProposalRevision ?? 1) ||
                    r.approvedAuthorityDigest !==
                        expectApprovedAuthorityDigest) {
                    return { ok: false,
                             reasonCode: "CAP_RATIFICATION_REQUIRED",
                             detail: "binding ratifikasi tidak cocok " +
                                     "(stale/tamper)" };
                }
                const conflict =
                    terminalResurrectionConflict(prevCap?.status ?? null, capabilityId);
                if (conflict) return conflict;

                if (prevCap && isBuiltinToolCapability(capabilityId)) {
                    for (let i = consumption.length - 1; i >= 0; i--) {
                        if (consumption[i].capability_id === capabilityId) consumption.splice(i, 1);
                    }
                }
                caps.set(capabilityId, {
                    status,
                    generation,
                    payload: normalizeCapabilityPayload(payload)
                });
                ratifications.set(ratificationId, {
                    ...JSON.parse(JSON.stringify(r)),
                    consumedAt: new Date().toISOString(),
                    consumedByCapabilityId: capabilityId
                });
                for (const e of events ?? []) await api.appendEvent(e);
                return { ok: true };
            }
            catch (error) {
                // Rollback snapshot agar tidak ada state setengah jadi.
                if (prevCap) caps.set(capabilityId, prevCap);
                else caps.delete(capabilityId);
                if (prevRat) ratifications.set(ratificationId, prevRat);
                else ratifications.delete(ratificationId);
                events.length = eventsMark;
                throw error;
            }
        },

        /**
         * ATOMIK: revalidasi parent + reservasi budget delegable + tulis
         * child + event. Total budget anak TIDAK bisa melebihi budget
         * parent (anti sibling-amplification).
         */
        async _delegateGrantMethodImpl({ childCapabilityId, childStatus,
                                    childGeneration, childPayload,
                                    parentCapabilityId,
                                    expectParentGeneration,
                                    reserveAmount, events }) {
            const prevChild = caps.get(childCapabilityId) ?? null;
            const eventsMark = events.length;
            try {
                const parent = caps.get(parentCapabilityId) ?? null;
                if (!parent) {
                    return { ok: false, reasonCode: "CAP_NOT_FOUND",
                             detail: "parent hilang saat commit" };
                }
                if (parent.status !== "ACTIVE") {
                    return { ok: false,
                             reasonCode: parent.status === "REVOKED"
                                 ? "CAP_REVOKED"
                                 : parent.status === "EXPIRED"
                                     ? "CAP_EXPIRED"
                                     : "CAP_INACTIVE",
                             detail: "parent berubah status saat commit" };
                }
                if (Number.isFinite(expectParentGeneration) &&
                    parent.generation !== expectParentGeneration) {
                    return { ok: false,
                             reasonCode: "CAP_GENERATION_STALE",
                             detail: "parent bergeneration saat commit" };
                }

                const reserved = reservationsFor(parentCapabilityId);

                if (typeof reserveAmount === "number") {
                    // Kapasitas efektif parent (konsumsi sendiri +
                    // reservasi anak mengurangi kuota delegasi):
                    const parentMax = parent.payload?.maxExecutions;
                    if (typeof parentMax === "number") {
                        const remaining =
                            parentMax - usedFor(parentCapabilityId) -
                            reserved;
                        if (reserveAmount > remaining) {
                            return { ok: false,
                                     reasonCode:
                                         "CAP_DELEGATION_BUDGET_EXHAUSTED",
                                     detail:
                                         `delegable budget habis di ` +
                                         `'${parentCapabilityId}': ` +
                                         `terpakai ` +
                                         `${usedFor(parentCapabilityId)} + ` +
                                         `reservasi ${reserved} / ` +
                                         `${parentMax}, diminta ` +
                                         `${reserveAmount}` };
                        }
                    }
                    // Invarian konservasi divalidasi terhadap SEMUA
                    // leluhur finite sampai root, dalam tx yang sama.
                    const integ = ancestorIntegrityViolation(
                        parentCapabilityId);
                    if (integ) return integ;
                }

                if (prevChild) {
                    return { ok: false, reasonCode: "CAP_MALFORMED",
                             detail: "capability_id child sudah ada" };
                }

                caps.set(childCapabilityId, {
                    status: childStatus,
                    generation: childGeneration,
                    payload: normalizeCapabilityPayload(childPayload)
                });
                delegationReservations.set(childCapabilityId, {
                    parent: parentCapabilityId,
                    amount: typeof reserveAmount === "number"
                        ? reserveAmount : 0,
                    at: new Date().toISOString()
                });
                for (const e of events ?? []) await api.appendEvent(e);
                return { ok: true, reservedTotal: reserved };
            }
            catch (error) {
                if (prevChild) caps.set(childCapabilityId, prevChild);
                else caps.delete(childCapabilityId);
                delegationReservations.delete(childCapabilityId);
                events.length = eventsMark;
                throw error;
            }
        },

        /**
         * ATOMIK anti-TOCTOU: seluruh revalidasi (exists/ACTIVE/generation/
         * notBefore/expiry/budget) terjadi pada unit atomik yang sama
         * dengan penulisan ledger konsumsi.
         */
        async _consumeExecutionMethodImpl({ capabilityId, at, meta, nowMs }) {
            const entry = caps.get(capabilityId) ?? null;
            const prevStatus = entry?.status ?? null;
            const eventsMark = events.length;
            const payload = entry?.payload ?? null;
            const used = usedFor(capabilityId);
            const outstandingReservations =
                reservationsFor(capabilityId);
            const curGen = entry
                ? (generations.get(payload?.subject) ?? 0)
                : undefined;

            try {
                const verdict = evaluateConsumption({
                    capEntry: entry, used, currentGeneration: curGen,
                    nowMs, outstandingReservations });
                if (!verdict.ok) {
                    return { ok: false, reasonCode: verdict.reasonCode,
                             detail: verdict.detail ?? null, used };
                }

                const cid = uuid();
                consumption.push({ consumption_id: cid,
                    capability_id: capabilityId, at, meta });
                const newUsed = used + 1;
                const max = payload.maxExecutions;
                const exhausted =
                    typeof max === "number" &&
                    newUsed + Math.max(0, outstandingReservations) >= max;

                if (exhausted) {
                    entry.status = "EXHAUSTED";
                    await api.appendEvent({
                        eventId: uuid(), type: "CAPABILITY_EXHAUSTED",
                        capability_id: capabilityId, actor: "registry",
                        at, payload: { maxExecutions: max } });
                }
                await api.appendEvent(
                    consumptionEvent(capabilityId, at, newUsed, cid));

                return { ok: true, used: newUsed, consumptionId: cid,
                         exhausted, maxExecutions: max };
            }
            catch (error) {
                // Rollback: ledger + status + event kembali seperti semula.
                consumption.length = used;
                if (entry && prevStatus) entry.status = prevStatus;
                events.length = eventsMark;
                throw error;
            }
        },

        /* Wrapper serial: setiap operasi atomik berjalan eksklusif. */
        issueRootGrantAtomic(opts) {
            return serialize(() => api._issueRootGrantMethodImpl(opts));
        },
        delegateGrantAtomic(opts) {
            return serialize(() => api._delegateGrantMethodImpl(opts));
        },
        consumeExecutionAtomic(opts) {
            return serialize(() => api._consumeExecutionMethodImpl(opts));
        }
    };

    return api;
}

/* ------------------------------------------------------------------ */
/* SQLITE BACKEND                                                       */
/* ------------------------------------------------------------------ */

function createSqliteAuthorityStore(database) {

    // TRANSACTION OWNERSHIP (HC-TX-MIGRATION): Database owns
    // BEGIN IMMEDIATE / COMMIT / ROLLBACK via database.transaction().
    // This store owns transaction BODY only. Serialization, poison tracking,
    // and connection lifecycle are delegated to Database's gate queue.
    //
    // Policy DENY uses the rollbackResult sentinel: throw inside the callback
    // triggers Database's ROLLBACK, and the .catch() unwraps the sentinel so
    // the caller receives a structured denial, not an infrastructure error.

    async function reservationsFor(parentCapabilityId) {
        const r = await database.get(
            `SELECT COALESCE(SUM(amount),0) AS total
               FROM capability_delegations
              WHERE parent_capability_id=?`, [parentCapabilityId]);
        return r.total;
    }

    async function usedFor(capabilityId) {
        const r = await database.get(
            `SELECT COUNT(*) AS n FROM capability_consumption
              WHERE capability_id=?`, [capabilityId]);
        return r.n;
    }

    /**
     * Validasi konservasi terhadap SEMUA leluhur finite sampai root
     * (lihat memori backend untuk semantik lengkap).
     */
    async function ancestorIntegrityViolation(startCapabilityId, tx) {
        let cursor = startCapabilityId;
        let hops = 0;
        while (cursor && hops++ < 64) {
            const row = await tx.get(
                `SELECT payload FROM authority_capabilities
                  WHERE capability_id=?`, [cursor]);
            if (!row) break;
            const nodePayload = JSON.parse(row.payload);
            const max = nodePayload?.maxExecutions;
            if (typeof max === "number") {
                const usedN = await tx.get(
                    `SELECT COUNT(*) AS n FROM capability_consumption
                      WHERE capability_id=?`, [cursor]);
                const reserved = await tx.get(
                    `SELECT COALESCE(SUM(amount),0) AS total
                       FROM capability_delegations
                      WHERE parent_capability_id=?`, [cursor]);
                if (usedN.n + reserved.total > max) {
                    return { ok: false,
                             reasonCode: "CAP_DELEGATION_BUDGET_EXHAUSTED",
                             detail:
                                 `inkonservasi anggaran pada '${cursor}': ` +
                                 `terpakai ${usedN.n} + reservasi ${reserved.total} ` +
                                 `> ${max}` };
                }
            }
            cursor = nodePayload?.parentCapabilityId ?? null;
        }
        return null;
    }

    function rollbackResult(value) {
        // Melempar sentinel internal untuk membatalkan transaksi tanpa
        // mengubah hasil jadi exception bagi pemanggil.
        // POLICY_DENY != TX_CALLBACK_FAILURE: the sentinel is caught by
        // the .catch() after database.transaction() and unwrapped into a
        // structured denial result. Database sees a throw (triggers ROLLBACK)
        // but the caller never sees an infrastructure error.
        const err = new Error("__TX_DENY__");
        err.txDeny = value;
        return err;
    }

    function mapTxError(error) {
        if (error && error.txDeny) return error.txDeny;
        if (error?.code === "DB_TX_ROLLBACK_FAILED") {
            const err = new Error("AUTHORITY_TX_ROLLBACK_FAILED: ROLLBACK gagal; state transaksi tidak terbukti bersih");
            err.code = "AUTHORITY_TX_ROLLBACK_FAILED";
            err.cause = error.cause ?? error;
            err.originalError = error.callbackError ?? error;
            throw err;
        }
        if (error?.code === "DB_POISONED" || database.gate?.poisonError) {
            const err = new Error("AUTHORITY_TX_POISONED: koneksi tidak terbukti bersih; buka ulang store");
            err.code = "AUTHORITY_TX_POISONED";
            err.cause = database.gate?.poisonError ?? error;
            throw err;
        }
        throw error;
    }

    function assertUsable() {
        if (database.gate?.poisonError) {
            const err = new Error("AUTHORITY_TX_POISONED: koneksi tidak terbukti bersih; buka ulang store");
            err.code = "AUTHORITY_TX_POISONED";
            err.cause = database.gate.poisonError;
            throw err;
        }
    }

    const api = {
        backend: "sqlite",

        async upsertCapability(id, status, generation, payload) {
            const normalized = normalizeCapabilityPayload(payload);
            const encoded = JSON.stringify(normalized);
            await database.run(
                `INSERT INTO authority_capabilities (capability_id,status,subject,generation,payload)
                 VALUES (?,?,?,?,?)
                 ON CONFLICT(capability_id) DO UPDATE SET
                   status=excluded.status,
                   subject=excluded.subject,
                   generation=excluded.generation,
                   payload=excluded.payload`,
                [id, status, normalized.subject, generation, encoded]);
        },
        async getCapability(id) {
            const r = await database.get(
                "SELECT status,generation,payload FROM authority_capabilities WHERE capability_id=?",
                [id]);
            if (!r) return null;
            const p = JSON.parse(r.payload);
            return { status: r.status, generation: r.generation, payload: p };
        },
        async listCapabilitiesBySubject(subject) {
            const rows = await database.all(
                `SELECT capability_id,status,generation,payload FROM authority_capabilities
                  WHERE JSON_EXTRACT(payload,'$.subject')=?`, [subject]);
            return rows.map(r => ({
                capability_id: r.capability_id,
                status: r.status, generation: r.generation,
                payload: JSON.parse(r.payload)
            }));
        },

        async appendEvent(e) {
            await database.run(
                `INSERT INTO capability_events
                   (event_id,type,capability_id,actor,at,payload)
                 VALUES (?,?,?,?,?,?)`,
                [e.event_id ?? e.eventId, e.type, e.capability_id ?? null,
                 e.actor, e.at, JSON.stringify(e.payload ?? {})]);
        },
        async listEvents(capabilityId) {
            const rows = await database.all(
                `SELECT event_id AS eventId,type,capability_id AS capabilityId,
                        actor,at,payload
                   FROM capability_events WHERE capability_id=?
                  ORDER BY seq ASC`, [capabilityId]);
            return rows.map(r => ({ ...r, payload: JSON.parse(r.payload) }));
        },

        async countConsumption(capabilityId) {
            const r = await database.get(
                "SELECT COUNT(*) AS n FROM capability_consumption WHERE capability_id=?",
                [capabilityId]);
            return r.n;
        },

        async getGeneration(subject) {
            const r = await database.get(
                "SELECT generation FROM subject_generations WHERE subject=?",
                [subject]);
            return r ? r.generation : 0;
        },
        async bumpGeneration(subject, at) {
            await database.run(
                `INSERT INTO subject_generations (subject,generation,updated_at)
                 VALUES (?,1,?)
                 ON CONFLICT(subject) DO UPDATE SET
                   generation=generation+1, updated_at=excluded.updated_at`,
                [subject, at]);
            return this.getGeneration(subject);
        },

        async upsertRatification(r) {
            await database.run(
                `INSERT INTO owner_ratifications
                   (ratification_id,proposal_digest,decision,payload)
                 VALUES (?,?,?,?)
                 ON CONFLICT(ratification_id) DO UPDATE SET
                   proposal_digest=excluded.proposal_digest,
                   decision=excluded.decision,
                   payload=excluded.payload`,
                [r.ratificationId, r.proposalDigest ?? "", r.decision,
                 JSON.stringify(r)]);
        },
        async getRatification(rid) {
            const r = await database.get(
                `SELECT proposal_digest AS proposalDigest,decision,payload
                   FROM owner_ratifications WHERE ratification_id=?`, [rid]);
            if (!r) return null;
            const payload = JSON.parse(r.payload);
            return { ...payload, proposalDigest: r.proposalDigest,
                     decision: r.decision };
        },
        async findRatificationByProposal(pid) {
            const r = await database.get(
                `SELECT ratification_id, proposal_digest AS proposalDigest, decision, payload
                   FROM owner_ratifications WHERE proposal_id=? AND decision='APPROVED'
                  ORDER BY rowid DESC LIMIT 1`, [pid]);
            if (!r) return null;
            const payload = JSON.parse(r.payload);
            return { ...payload, ratificationId: r.ratification_id,
                     proposalDigest: r.proposalDigest, decision: r.decision };
        },

        async upsertProposal(p) {
            await database.run(
                `INSERT INTO evolution_proposals
                   (proposal_id,revision,digest,status,payload)
                 VALUES (?,?,?,?,?)
                 ON CONFLICT(proposal_id) DO UPDATE SET
                   revision=excluded.revision, digest=excluded.digest,
                   status=excluded.status, payload=excluded.payload`,
                [p.proposalId, p.revision ?? 1, p.digest ?? "",
                 p.status ?? "DRAFT", JSON.stringify(p)]);
        },
        async getProposal(pid) {
            const r = await database.get(
                `SELECT revision,digest,status,payload FROM evolution_proposals
                  WHERE proposal_id=?`, [pid]);
            if (!r) return null;
            const payload = JSON.parse(r.payload);
            return { ...payload, revision: r.revision, digest: r.digest,
                     status: r.status };
        },

        async getDelegationReservations(parentCapabilityId) {
            const rows = await database.all(
                `SELECT child_capability_id AS childCapabilityId,
                        parent_capability_id AS parent, amount, at
                   FROM capability_delegations
                  WHERE parent_capability_id=?`,
                [parentCapabilityId]);
            return rows;
        },

        /** ATOMIK: ratifikasi one-shot + grant + event (§E/§F/§tx).
         *  Database owns BEGIN/COMMIT/ROLLBACK via database.transaction(). */
        issueRootGrantAtomic({ capabilityId, status, generation, payload,
                               ratificationId, expectProposalDigest,
                               expectProposalRevision,
                               expectApprovedAuthorityDigest, events }) {
            return database.transaction(async (tx) => {
                const r = await tx.get(
                    `SELECT decision,payload FROM owner_ratifications
                      WHERE ratification_id=?`, [ratificationId]);
                const rp = r ? JSON.parse(r.payload) : null;
                if (!r || r.decision !== "APPROVED") {
                    throw rollbackResult({
                        ok: false, reasonCode: "CAP_RATIFICATION_REQUIRED",
                        detail: "ratifikasi APPROVED tidak ditemukan" });
                }
                if (rp.consumedAt) {
                    throw rollbackResult({
                        ok: false, reasonCode: "CAP_RATIFICATION_CONSUMED",
                        detail: "ratifikasi sudah dikonsumsi " +
                                "(satu APPROVED = satu root grant)" });
                }
                if (rp.proposalDigest !== expectProposalDigest ||
                    (rp.proposalRevision ?? 1) !==
                        (expectProposalRevision ?? 1) ||
                    rp.approvedAuthorityDigest !==
                        expectApprovedAuthorityDigest) {
                    throw rollbackResult({
                        ok: false, reasonCode: "CAP_RATIFICATION_REQUIRED",
                        detail: "binding ratifikasi tidak cocok (stale/tamper)" });
                }

                const existing = await tx.get(
                    `SELECT status FROM authority_capabilities
                      WHERE capability_id=?`, [capabilityId]);
                const conflict =
                    terminalResurrectionConflict(existing?.status ?? null, capabilityId);
                if (conflict) throw rollbackResult(conflict);

                const normalized = normalizeCapabilityPayload(payload);
                if (existing && isBuiltinToolCapability(capabilityId)) {
                    await tx.run(
                        `DELETE FROM capability_consumption
                          WHERE capability_id=?`, [capabilityId]);
                    await tx.run(
                        `UPDATE authority_capabilities
                            SET status=?, subject=?, generation=?, payload=?
                          WHERE capability_id=?`,
                        [status, normalized.subject, generation,
                         JSON.stringify(normalized), capabilityId]);
                } else {
                    await tx.run(
                        `INSERT INTO authority_capabilities
                           (capability_id,status,subject,generation,payload)
                         VALUES (?,?,?,?,?)`,
                        [capabilityId, status, normalized.subject, generation,
                         JSON.stringify(normalized)]);
                }

                rp.consumedAt = new Date().toISOString();
                rp.consumedByCapabilityId = capabilityId;
                await tx.run(
                    `UPDATE owner_ratifications SET payload=?
                      WHERE ratification_id=?`,
                    [JSON.stringify(rp), ratificationId]);

                for (const e of events ?? []) {
                    await tx.run(
                        `INSERT INTO capability_events
                           (event_id,type,capability_id,actor,at,payload)
                         VALUES (?,?,?,?,?,?)`,
                        [e.event_id ?? e.eventId, e.type,
                         e.capability_id ?? null, e.actor, e.at,
                         JSON.stringify(e.payload ?? {})]);
                }
                return { ok: true };
            }).catch(mapTxError);
        },

        /** ATOMIK: revalidasi parent + reservasi + child + event. */
        delegateGrantAtomic({ childCapabilityId, childStatus,
                              childGeneration, childPayload,
                              parentCapabilityId,
                              expectParentGeneration,
                              reserveAmount, events }) {
            return database.transaction(async (tx) => {
                const parentRow = await tx.get(
                    `SELECT status,generation,payload
                       FROM authority_capabilities WHERE capability_id=?`,
                    [parentCapabilityId]);
                if (!parentRow) {
                    throw rollbackResult({
                        ok: false, reasonCode: "CAP_NOT_FOUND",
                        detail: "parent hilang saat commit" });
                }
                if (parentRow.status !== "ACTIVE") {
                    throw rollbackResult({
                        ok: false,
                        reasonCode: parentRow.status === "REVOKED"
                            ? "CAP_REVOKED"
                            : parentRow.status === "EXPIRED"
                                ? "CAP_EXPIRED" : "CAP_INACTIVE",
                        detail: "parent berubah status saat commit" });
                }
                if (Number.isFinite(expectParentGeneration) &&
                    parentRow.generation !== expectParentGeneration) {
                    throw rollbackResult({
                        ok: false, reasonCode: "CAP_GENERATION_STALE",
                        detail: "parent bergeneration saat commit" });
                }

                const reservedRow = await tx.get(
                    `SELECT COALESCE(SUM(amount),0) AS total
                       FROM capability_delegations
                      WHERE parent_capability_id=?`,
                    [parentCapabilityId]);
                const reserved = reservedRow.total;

                if (typeof reserveAmount === "number") {
                    // Kapasitas efektif parent (konsumsi sendiri +
                    // reservasi anak mengurangi kuota delegasi):
                    const parentMax =
                        JSON.parse(parentRow.payload).maxExecutions;
                    if (typeof parentMax === "number") {
                        const usedRow = await tx.get(
                            `SELECT COUNT(*) AS n FROM capability_consumption
                              WHERE capability_id=?`, [parentCapabilityId]);
                        const remaining = parentMax - usedRow.n - reserved;
                        if (reserveAmount > remaining) {
                            throw rollbackResult({
                                ok: false,
                                reasonCode:
                                    "CAP_DELEGATION_BUDGET_EXHAUSTED",
                                detail:
                                    `delegable budget habis di ` +
                                    `'${parentCapabilityId}': terpakai ` +
                                    `${usedRow.n} + reservasi ${reserved} / ` +
                                    `${parentMax}, diminta ` +
                                    `${reserveAmount}` });
                        }
                    }
                    // Invarian konservasi terhadap SEMUA leluhur finite
                    // sampai root, dalam transaksi yang sama.
                    const integ = await ancestorIntegrityViolation(
                        parentCapabilityId, tx);
                    if (integ) throw rollbackResult(integ);
                }

                const dup = await tx.get(
                    `SELECT capability_id FROM authority_capabilities
                      WHERE capability_id=?`, [childCapabilityId]);
                if (dup) {
                    throw rollbackResult({
                        ok: false, reasonCode: "CAP_MALFORMED",
                        detail: "capability_id child sudah ada" });
                }

                const normalized = normalizeCapabilityPayload(childPayload);
                await tx.run(
                    `INSERT INTO authority_capabilities
                       (capability_id,status,subject,generation,payload)
                     VALUES (?,?,?,?,?)`,
                    [childCapabilityId, childStatus, normalized.subject,
                     childGeneration, JSON.stringify(normalized)]);

                await tx.run(
                    `INSERT INTO capability_delegations
                       (child_capability_id,parent_capability_id,amount,at)
                     VALUES (?,?,?,?)`,
                    [childCapabilityId, parentCapabilityId,
                     typeof reserveAmount === "number" ? reserveAmount : 0,
                     new Date().toISOString()]);

                for (const e of events ?? []) {
                    await tx.run(
                        `INSERT INTO capability_events
                           (event_id,type,capability_id,actor,at,payload)
                         VALUES (?,?,?,?,?,?)`,
                        [e.event_id ?? e.eventId, e.type,
                         e.capability_id ?? null, e.actor, e.at,
                         JSON.stringify(e.payload ?? {})]);
                }
                return { ok: true, reservedTotal: reserved };
            }).catch(mapTxError);
        },

        /** ATOMIK anti-TOCTOU: revalidasi penuh + ledger + event. */
        consumeExecutionAtomic({ capabilityId, at, meta, nowMs }) {
            return database.transaction(async (tx) => {
                const row = await tx.get(
                    `SELECT status,generation,payload
                       FROM authority_capabilities WHERE capability_id=?`,
                    [capabilityId]);
                const capEntry = row
                    ? { status: row.status, generation: row.generation,
                        payload: JSON.parse(row.payload) }
                    : null;

                let curGen;
                if (capEntry) {
                    const g = await tx.get(
                        `SELECT generation FROM subject_generations
                          WHERE subject=?`, [capEntry.payload?.subject]);
                    curGen = g ? g.generation : 0;
                }

                const usedRow = await tx.get(
                    `SELECT COUNT(*) AS n FROM capability_consumption
                      WHERE capability_id=?`, [capabilityId]);
                const outstandingReservations = (await tx.get(
                    `SELECT COALESCE(SUM(amount),0) AS total
                       FROM capability_delegations
                      WHERE parent_capability_id=?`, [capabilityId])).total;

                const verdict = evaluateConsumption({
                    capEntry, used: usedRow.n,
                    currentGeneration: curGen, nowMs,
                    outstandingReservations });
                if (!verdict.ok) {
                    throw rollbackResult({
                        ok: false, reasonCode: verdict.reasonCode,
                        detail: verdict.detail ?? null, used: usedRow.n });
                }

                const cid = uuid();
                await tx.run(
                    `INSERT INTO capability_consumption
                       (consumption_id,capability_id,at,meta)
                     VALUES (?,?,?,?)`,
                    [cid, capabilityId, at, JSON.stringify(meta ?? {})]);

                const newUsed = usedRow.n + 1;
                const max = capEntry.payload.maxExecutions;
                const exhausted =
                    typeof max === "number" &&
                    newUsed + Math.max(0, outstandingReservations) >= max;

                if (exhausted) {
                    await tx.run(
                        `UPDATE authority_capabilities SET status='EXHAUSTED'
                          WHERE capability_id=?`, [capabilityId]);
                    await tx.run(
                        `INSERT INTO capability_events
                           (event_id,type,capability_id,actor,at,payload)
                         VALUES (?,?,?,?,?,?)`,
                        [uuid(), "CAPABILITY_EXHAUSTED", capabilityId,
                         "registry", at,
                         JSON.stringify({ maxExecutions: max })]);
                }

                const ev = consumptionEvent(capabilityId, at, newUsed, cid);
                await tx.run(
                    `INSERT INTO capability_events
                       (event_id,type,capability_id,actor,at,payload)
                     VALUES (?,?,?,?,?,?)`,
                    [ev.event_id ?? ev.eventId, ev.type, ev.capability_id,
                     ev.actor, ev.at, JSON.stringify(ev.payload)]);

                return { ok: true, used: newUsed, consumptionId: cid,
                         exhausted, maxExecutions: max };
            }).catch(mapTxError);
        }
    };

    const guarded = {};
    for (const [name, fn] of Object.entries(api)) {
        if (typeof fn !== "function") { guarded[name] = fn; continue; }
        guarded[name] = async (...args) => {
            assertUsable();
            return fn.apply(guarded, args);
        };
    }
    return guarded;
}

module.exports = {
    createMemoryAuthorityStore,
    createSqliteAuthorityStore,
    evaluateConsumption,
    terminalResurrectionConflict
};
