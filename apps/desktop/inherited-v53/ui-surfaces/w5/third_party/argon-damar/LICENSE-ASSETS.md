# DAMAR — Mochi Damar Name, Character, Icons, and Audio Assets

Kode sumber dasar berasal dari [Louis-CFM/coucou](https://github.com/Louis-CFM/coucou) yang dilisensikan di bawah **MIT License**. Sesuai ketentuan `LICENSE-ASSETS.md` pada repositori asli (*"If you fork Coucou to ship your own app, that's welcome under the MIT License: just give it your own name, icon, character and sounds"*), seluruh aset merek, karakter, ikon, dan suara pada fork ini telah diganti sepenuhnya menjadi **Mochi Damar** (**DAMAR**):

1. **Nama & Identitas**: **Mochi Damar** (*pendamping digital DAMAR*) dan ekosistem **DAMAR**.
2. **Karakter Maskot**: **Mochi Damar** — *spirit companion DAMAR* dengan tudung api keemasan, jubah biru malam (*midnight navy*), dan lambang api DAMAR.
3. **Ikon**:
   - `Logo (Emblem)` (`icons/logo_emblem.png`)
   - `Orb Avatar (Profil Bulat)` (`icons/orb_avatar.png`)
   - `Ikon Aplikasi (Silhouette)` (`icons/app_icon_silhouette.png`)
4. **Suara & Kartu Ciri Suara (Sound Cue)**:
   - Profil Suara: *Lembut, Hangat, Cerdas, Menenangkan, Futuristik halus*
   - Sound Cues: `wake.wav`, `idle.wav`, `alert.wav`, `recover.wav` di `sounds/`.
5. **Aset Visual & Stiker/Emote**:
   - `Orb Standby (Status Siaga / Default)`
   - `Dynamic Island (Notifikasi Ringkas & Interaktif)`
   - `Chat Avatar (Untuk Chat / Asisten)`
   - `App Icon (Aplikasi DAMAR)`
   - Stiker / Emote (Ekspresi Utama): `senang`, `berpikir`, `siaga`, `pulih`.

## Inventaris per kelompok (2026-11-29)

Ukuran dan sha256 tiap berkas tercatat di catatan audit, bukan di sini. Yang terbukti dari repositori:

- `sounds/` (18 wav): hanya 4 isi berbeda. 14 berkas lainnya adalah salinan byte-identik dari keempat cue di atas:
  `wake.wav` = `drop`, `greet`, `open`, `peek`; `idle.wav` = `breath`, `hover`, `sleep`;
  `alert.wav` = `approval`, `dizzy`, `poke`, `question`; `recover.wav` = `done`, `finish`, `pop`.
  Asal-usul keempat cue: provenans belum terdokumentasi (berkas ini hanya mencatat profil suaranya).
- `visuals/` (6 png): byte-identik dengan `apps/desktop/src/presence/renderer/argon-assets/visuals/`
  (`mochi_damar_hero*.png` = `damar_notch_hero*.png`); provenansnya tercatat di LICENSE-ASSETS.md folder itu.
- `icons/` (3 png) dan `emotes/` (4 png): provenans belum terdokumentasi.

Pembandingan hash dengan berkas upstream Louis-CFM/coucou untuk `sounds/`, `icons/` dan `emotes/` belum dilakukan.
