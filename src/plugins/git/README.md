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

Izin: `process:exec` (kosakata yang sama dengan plugin docker).
