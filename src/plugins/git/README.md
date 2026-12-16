# Git (plugin bawaan Damar)

Operasi git terstruktur — argumen selalu array `execFile`, tidak
pernah string shell:

- Baca: `git_status`, `git_log`, `git_diff`.
- Tulis bergerbang: `git_commit`, `git_push`. Keduanya hanya boleh
  dipanggil dengan persetujuan eksplisit Owner lewat jalur aksi
  kanonis Damar (Authority Gate); persetujuan push bersifat per
  kejadian.

Pengaman: path repo divalidasi sebagai repo git sungguhan, token
bebas (remote/branch/ref/path) ditolak bila diawali `-` atau
mengandung pemisah shell, ada timeout proses, keluaran dibatasi,
dan `GIT_TERMINAL_PROMPT=0` supaya git tidak menggantung menunggu
kredensial.

Repo target tidak dipercaya: config dan hook repo tidak pernah
menjalankan perintah. Setiap pemanggilan git menimpa kunci config yang
bernilai perintah (fsmonitor, diff.external, textconv, filter, pager,
sshCommand, askPass, credential helper, gpg, receive-pack, alias, dan
lainnya), mengarahkan hook ke folder kosong, dan tidak mewarisi env
`GIT_*` pemanggil.

`git_push` hanya menerima nama remote yang sudah terdaftar di repo
(`git remote`); URL atau jalur sebagai remote ditolak. Refspec
penghapusan (`:branch`) dan force (`+src:dst`) ditolak kecuali
`allowDelete: true` / `allowForce: true` dinyatakan eksplisit; kedua
nilai itu tampil di kartu persetujuan bersama argumen lain.

Config repo tidak bisa mengubah apa yang didorong: refspec selalu
dikirim eksplisit `src:dst` (branch kosong = `HEAD:refs/heads/<branch
saat ini>`, HEAD terlepas ditolak), `remote.<x>.mirror`,
`remote.<x>.push`, `push.default`, `push.followTags`, dan
`push.recurseSubmodules` dari repo tidak berlaku. URL push remote
diresolusi dulu (termasuk `pushurl` dan `insteadOf`/`pushInsteadOf`)
dan wajib transport jaringan (https/http/ssh/git); jalur lokal,
`file://`, dan jalur relatif ditolak, karena transport lokal
menjalankan hook repo tujuan. URL hasil resolusi dan refspec yang
dikirim tampil di kartu persetujuan.

Izin: `process:exec` (kosakata yang sama dengan plugin docker).
