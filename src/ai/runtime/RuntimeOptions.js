class RuntimeOptions {

    constructor({

        defaultProvider = null,

        defaultModel = null,

        // Batas satu panggilan model (putaran tool) untuk semua provider.
        timeout = 120000,

        // Putaran PERTAMA tiap permintaan pada model lokal (in-process
        // llamacpp/GGUF luring, atau endpoint OpenAI-compatible di alamat
        // loopback seperti Ollama/LM Studio) memakai anggaran kelas desktop:
        // di mesin CPU-only, muat model + prefill prompt pertama bisa jauh
        // melewati 120 detik. Putaran berikutnya dan provider cloud tetap
        // memakai `timeout`. Sama dengan batas penyedia Core desktop (600 dtk).
        localFirstRoundTimeout = 600000,

        retry = {

            enabled: true,

            attempts: 3,

            delay: 1000

        },

        logging = {

            enabled: true

        },

        metrics = {

            enabled: true

        },

        events = {

            enabled: true

        },

        // Canonical descriptive V1 evidence owner. Null means no registry
        // was composed; an empty registry remains a distinct object state.
        capabilityRegistry = null,

        // Trusted composition-only shadow guard. RuntimeExecutor verifies its
        // module-private brand; request data cannot select this behavior.
        shadowToolGuard = null

    } = {}) {

        this.defaultProvider = defaultProvider;

        this.defaultModel = defaultModel;

        this.timeout = timeout;

        this.localFirstRoundTimeout = localFirstRoundTimeout;

        this.retry = {

            ...retry

        };

        this.logging = {

            ...logging

        };

        this.metrics = {

            ...metrics

        };

        this.events = {

            ...events

        };

        this.capabilityRegistry = capabilityRegistry;

        this.shadowToolGuard = shadowToolGuard;

        // Tanpa batas iterasi tool (praktis tak terbatas) — Damar boleh
        // merangkai tool sebanyak yang dibutuhkan. Rem pengaman tetap ada:
        // RuntimeExecutor akan berhenti bila terdeteksi memanggil tool
        // yang sama berulang tanpa hasil baru (anti loop liar).
        this.maxToolIterations = Number.MAX_SAFE_INTEGER;


    }

}

module.exports = RuntimeOptions;
