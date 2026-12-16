---
name: remote-ssh
description: Connect to owner-approved remote hosts over SSH with key authentication and host fingerprint verification; run remote commands, transfer files with scp/sftp, and use jump hosts or tunnels when needed.
---

# Remote SSH

## Kapan dipakai
- Tugas harus dijalankan di mesin lain yang dapat dijangkau lewat SSH.
- Berkas perlu dipindah ke atau dari host jarak jauh secara aman.
- Layanan di host remote hanya bisa dijangkau lewat tunnel atau jump host.
- Pemeriksaan atau perbaikan harus dilakukan di server, bukan di mesin lokal.

## Langkah
1. Pastikan host tujuan termasuk daftar host yang diizinkan Owner; host di luar daftar tidak boleh disambungkan.
2. Gunakan autentikasi kunci; kata sandi hanya bila kunci benar-benar tidak tersedia dan Owner menyetujui.
3. Verifikasi fingerprint host terhadap known_hosts sebelum sesi pertama; fingerprint yang berubah tanpa penjelasan adalah sinyal berhenti.
4. Buka sesi dengan timeout koneksi yang wajar dan catat host, pengguna, dan tujuan sesi.
5. Jalankan perintah remote seminimal mungkin untuk mencapai tujuan; hindari sesi interaktif yang menggantung.
6. Untuk perintah panjang, gunakan mekanisme yang hasilnya bisa diambil kembali (log berkas atau sesi bernama) agar tidak hilang saat koneksi putus.
7. Transfer berkas dengan scp atau sftp; verifikasi ukuran atau hash berkas di tujuan sesudah transfer.
8. Gunakan jump host bila host tujuan tidak terekspos langsung; jangan membuka akses baru hanya demi kemudahan.
9. Port forwarding dan tunnel hanya untuk kebutuhan tugas yang jelas, dan tutup sesudah selesai.
10. Perintah destruktif di host remote (hapus, timpa konfigurasi, restart layanan kritis) wajib persetujuan Owner atau Authority Gate sebelum dijalankan.
11. Akhiri sesi secara eksplisit dan laporkan perintah yang dijalankan, hasil, dan perubahan yang dibuat.

## Aturan aman
- Private key tidak pernah dicetak, disalin ke log, atau disimpan di tempat baru tanpa izin Owner.
- Jangan menonaktifkan verifikasi host key (StrictHostKeyChecking) demi melewati error.
- Jangan menerima fingerprint baru secara buta; konfirmasikan lewat jalur tepercaya.
- Kredensial yang terlihat di output remote disamarkan sebelum ditampilkan atau dicatat.
- Sesi ke host produksi diperlakukan lebih ketat: baca dulu, ubah belakangan, dan selalu bisa dibatalkan.
- Tunnel yang membuka layanan internal ke luar harus seizin Owner dan berbatas waktu.

## Catatan kerja
- Daftar host yang diizinkan dan fingerprint tepercayanya dikelola Owner; jangan menambah host sendiri.
- Kenali perbedaan shell dan sistem operasi host remote sebelum menyusun perintah.
- Perintah yang gagal karena jaringan dibedakan dari perintah yang gagal di sisi remote.
- Transfer besar direncanakan waktunya dan bisa dilanjutkan bila terputus.
- Hasil pemeriksaan remote dilaporkan dengan konteks host dan waktu pemeriksaannya.
- Bila host yang sama dipakai berulang, catat cara aksesnya tanpa mencatat kredensial.
- Sesi yang tidak ditutup dengan benar bisa meninggalkan proses menggantung di remote; periksa.
- Perubahan konfigurasi SSH client sendiri (mis. known_hosts) dilakukan hati-hati dan tercatat.

## Contoh
Pengguna: "Cek kenapa layanan di server berhenti."
Damar memverifikasi fingerprint server dari known_hosts, masuk dengan kunci, membaca log layanan dan status proses, lalu melaporkan penyebabnya tanpa mengubah apa pun di server.
