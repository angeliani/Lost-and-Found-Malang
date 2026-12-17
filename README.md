# Lost & Found

Web lokal ini memakai satu aplikasi Node.js dengan backend Express dan frontend HTML, CSS, serta JavaScript biasa. Frontend mengambil data laporan melalui API JSON. Warga bisa membuat atau mencari laporan kehilangan dan penemuan. Petugas Pos menggunakan panel untuk memeriksa kandidat, menerima barang, dan mencatat serah-terima. MongoDB menyimpan laporan, Redis menyimpan status, dan Neo4j menghubungkan pasangan kandidat.

Compose ini menjalankan MongoDB 8.0 dengan **dua shard**. Setiap shard adalah replica set tiga anggota, dengan satu primary dan dua secondary. Satu config server menyimpan metadata cluster lokal, dan `mongo-router` menjalankan `mongos` sebagai endpoint untuk aplikasi dan MongoDB Compass. Konfigurasi ini ditujukan untuk pengujian di satu laptop. Port yang dipublikasikan terikat pada `127.0.0.1` dan akses database lokal menggunakan koneksi tanpa kredensial.

Koleksi `lost_found.laporan` memakai *range sharding* dengan key `{ "lokasi.kecamatan": 1, "waktu_kejadian": 1 }`. Gunakan penulisan nama kecamatan yang konsisten dan simpan waktu sebagai BSON `Date` dengan zona waktu eksplisit pada input. Dua zona awal memakai batas contoh **Lowokwaru, 1 November 2026 pukul 00.00 WIB**. Untuk Lowokwaru, laporan sebelum batas masuk ke `shardA`, sedangkan laporan mulai dari batas masuk ke `shardB`. Nilai kecamatan lainnya mengikuti urutan shard key. Batas ini dipilih agar demo dengan data sedikit bisa menunjukkan dokumen di kedua shard.

## Menjalankan di laptop

Ekstrak paket, lalu salin isi folder `mongodb-lost-found` ke folder proyek yang biasa kamu pakai. Pastikan folder `web` sejajar dengan `docker-compose.yml`. Jalankan perintah di bawah dari folder tersebut dengan Docker Desktop dalam mode Linux containers dan Docker Compose 2.23.1 atau lebih baru. Build pertama memerlukan internet untuk mengunduh image dan paket npm. Dengan nama proyek Compose yang sama, Docker memakai kembali volume database proyek.

```powershell
docker compose up -d --build
docker compose ps -a
```

Buka **http://localhost:8000** untuk melihat katalog dan membuat laporan. Pada **Akses petugas**, masuk dengan pengguna `petugas` dan kata sandi demo lokal `temu-malang-demo`. Kamu bisa mengatur `WEB_PORT`, `STAFF_USER`, dan `STAFF_PASSWORD` di file `.env` sebelah Compose. Jika halaman belum muncul, jalankan `docker compose logs --tail 50 web`. MongoDB siap saat `mongo-router` berstatus `healthy` dan kedua layanan init selesai dengan `Exited (0)`.

## Demo lewat browser

1. Buat laporan **kehilangan**, misalnya nama barang `Laptop demo biru`, kategori Elektronik, kecamatan Lowokwaru, pada **31 Oktober 2026 pukul 23.59 WIB**. Simpan ID laporan dan lihat status **Aktif**. Gunakan nama barang baru untuk setiap demo.
2. Buat laporan **penemuan** untuk nama barang, kategori, dan kecamatan yang sama pada **1 November 2026 pukul 00.00 WIB**. Tambahkan ciri khusus dan foto privat jika ingin menguji akses petugas. Buka detail kedua laporan. Status menjadi **Berpotensi Cocok** dan masing-masing menampilkan tautan kandidat.
3. Masuk sebagai petugas dan buka laporan penemuan. Catat penerimaan barang di Pos, periksa ciri khusus, buka foto jika tersedia, lalu mulai verifikasi pasangan. Kedua laporan akan berstatus **Dalam Verifikasi**.
4. Setelah verifikasi kepemilikan dan penyerahan barang, centang konfirmasi dan klik **Konfirmasi pengembalian**. Status kedua laporan menjadi **Dikembalikan**.

## Uji otomatis untuk Bab 4

Setelah web siap, jalankan perintah berikut. Setiap eksekusi membuat dua laporan demo baru dan satu foto kecil. ID dicetak ke terminal supaya kamu bisa mencari hasilnya di katalog. Untuk mengambil tangkapan layar tiap tahap, gunakan langkah manual di atas.

```powershell
docker compose exec web npm run demo
```

Skrip mengirim form melalui HTTP, memeriksa akses foto dan alur petugas, membaca status Redis, menghitung relasi Neo4j, lalu memakai `explain('executionStats')` di MongoDB untuk mengecek shard yang mengembalikan masing-masing dokumen. Hasil yang diharapkan adalah satu pasangan, kehilangan di `shardA`, penemuan di `shardB`, dan dua status akhir **Dikembalikan**.

## Koneksi database

| Layanan | Koneksi dari laptop | Koneksi dari jaringan Compose |
| --- | --- | --- |
| MongoDB | `mongodb://127.0.0.1:27018/lost_found` | `mongodb://mongo-router:27017/lost_found` atau `mongodb://mongo:27017/lost_found` |
| Redis master | `redis://127.0.0.1:6379` | `redis://redis-master:6379` |
| Redis replica | `redis://127.0.0.1:6380` | `redis://redis-replica:6379` |
| Neo4j | Browser `http://127.0.0.1:7474`, driver `bolt://127.0.0.1:7687` | `bolt://neo4j:7687` |

Port MongoDB di laptop memakai `27018` karena `27017` sudah bentrok pada pengujian sebelumnya. Untuk mengganti port yang dipublikasikan, atur `MONGO_ROUTER_PORT`, `REDIS_MASTER_PORT`, `REDIS_REPLICA_PORT`, `NEO4J_HTTP_PORT`, atau `NEO4J_BOLT_PORT` di PowerShell atau `.env`.

Login awal Neo4j memakai pengguna `neo4j` dan password demo `lostfound123`, sesuai Bab 3.1. Jika memakai password lain, atur `NEO4J_PASSWORD` sebelum startup pertama. Untuk memeriksa Redis, jalankan `docker compose exec redis-replica redis-cli INFO replication` dan cek `role:slave` serta `master_link_status:up`. Untuk memeriksa Neo4j, login ke Neo4j Browser lalu jalankan `RETURN 1 AS ok`.

Untuk membaca katalog publik dari secondary, gunakan `readPreference=secondaryPreferred` pada operasi baca atau koneksi khusus baca, misalnya `mongodb://mongo-router:27017/lost_found?readPreference=secondaryPreferred`. Mode ini bisa menampilkan data yang sedikit tertinggal karena jeda replikasi dan beralih ke primary ketika secondary yang sesuai tidak tersedia. Gunakan preferensi `primary` untuk membaca laporan segera setelah dibuat.

Jika setup gagal, periksa `docker compose logs mongo-repl-init mongo-router mongo-shard-init`. Gunakan `docker compose down` untuk menghentikan stack dengan volume data tetap tersimpan.

## Bukti sharding dan replikasi

Buka shell lewat router.

```powershell
docker compose exec mongo-router mongosh 'mongodb://127.0.0.1:27017/lost_found'
```

Di dalam `mongosh`, jalankan `sh.status()` untuk melihat kedua shard dan shard key. Lalu masukkan dua contoh berikut untuk memverifikasi distribusi. Perintah bisa dijalankan ulang dengan ID demo yang sama.

```javascript
const contoh = [
  {
    _id: 'DEMO-SHARD-A',
    jenis_laporan: 'kehilangan',
    nama_barang: 'Dompet',
    lokasi: { kota: 'Malang', kecamatan: 'Lowokwaru' },
    waktu_kejadian: ISODate('2026-10-20T09:00:00+07:00'),
  },
  {
    _id: 'DEMO-SHARD-B',
    jenis_laporan: 'penemuan',
    nama_barang: 'Dompet',
    lokasi: { kota: 'Malang', kecamatan: 'Lowokwaru' },
    waktu_kejadian: ISODate('2026-11-05T09:00:00+07:00'),
  },
];

for (const laporan of contoh) {
  const filter = {
    _id: laporan._id,
    'lokasi.kecamatan': laporan.lokasi.kecamatan,
    waktu_kejadian: laporan.waktu_kejadian,
  };
  db.laporan.updateOne(filter, { $setOnInsert: laporan }, { upsert: true });
  printjson(db.laporan.find(filter).explain('queryPlanner').queryPlanner.winningPlan.shards.map(s => s.shardName));
}

db.laporan.getShardDistribution();
```

Hasil yang diharapkan adalah `shardA` untuk `DEMO-SHARD-A` dan `shardB` untuk `DEMO-SHARD-B`. Dari PowerShell, cek peran replika pada tiap shard dengan perintah berikut. Setiap set seharusnya memiliki satu `PRIMARY` dan dua `SECONDARY`.

```powershell
docker compose exec mongo-shard-a1 mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'printjson(rs.status().members.map(m => [m.name, m.stateStr]))'
docker compose exec mongo-shard-b1 mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'printjson(rs.status().members.map(m => [m.name, m.stateStr]))'
```

## Struktur kode

- `web/app.js` mengelola form publik, sesi login, foto privat, dan tindakan petugas.
- `web/domain.js` memvalidasi laporan dan mengonversi waktu WIB ke BSON Date.
- `web/store.js` menghubungkan tiga database. Jika pencocokan atau pembaruan status tertunda, aplikasi mencoba lagi setiap sepuluh detik. Konfirmasi pasangan disimpan untuk kedua laporan dalam satu transaksi MongoDB.
- `web/views/` dan `web/public/style.css` berisi halaman dan tampilan web.
- `docker-compose.yml` memuat topologi database, konfigurasi sharding, service web, dan volume foto privat.
