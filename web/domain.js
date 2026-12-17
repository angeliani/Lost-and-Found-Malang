
const crypto = require('node:crypto');

const villagesByDistrict = {
  Blimbing: [
    'Balearjosari', 'Arjosari', 'Polowijen', 'Purwodadi', 'Pandanwangi',
    'Blimbing', 'Purwantoro', 'Bunulrejo', 'Kesatrian', 'Polehan', 'Jodipan'
  ],
  Kedungkandang: [
    'Kotalama', 'Mergosono', 'Bumiayu', 'Wonokoyo', 'Buring', 'Kedungkandang',
    'Lesanpuro', 'Sawojajar', 'Madyopuro', 'Cemorokandang', 'Arjowinangun', 'Tlogowaru'
  ],
  Klojen: [
    'Klojen', 'Samaan', 'Rampal Celaket', 'Kidul Dalem', 'Sukoharjo', 'Kasin',
    'Kauman', 'Oro-Oro Dowo', 'Bareng', 'Gadingkasri', 'Penanggungan'
  ],
  Lowokwaru: [
    'Tunggulwulung', 'Merjosari', 'Tlogomas', 'Dinoyo', 'Sumbersari',
    'Ketawanggede', 'Jatimulyo', 'Tunjungsekar', 'Mojolangu', 'Tulusrejo',
    'Lowokwaru', 'Tasikmadu'
  ],
  Sukun: [
    'Ciptomulyo', 'Gadang', 'Kebonsari', 'Bandungrejosari', 'Sukun',
    'Tanjungrejo', 'Pisang Candi', 'Bandulan', 'Karang Besuki', 'Mulyorejo',
    'Bakalan Krajan'
  ]
};
const districts = Object.keys(villagesByDistrict);

const categories = [
  'Elektronik',
  'Dokumen',
  'Dompet',
  'Kunci',
  'Tas',
  'Aksesori',
  'Lainnya'
];

const types = ['kehilangan', 'penemuan'];

const states = {
  active: 'Aktif',
  candidate: 'Berpotensi Cocok',
  verifying: 'Dalam Verifikasi',
  done: 'Dikembalikan'
};

function problem(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function normalize(s) {
  return String(s || '')
      .normalize('NFKC')
      .trim()
      .replace(/\s+/g, ' ')
      .toLocaleLowerCase('id');
}

function safeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseReport(form) {
  const field = (key, title, max, optional = false) => {
    const value = String(form.get(key) || '').trim();

    if ((!optional && !value) || value.length > max) {
      throw problem('Periksa isian ' + title + '.');
    }

    return value;
  };

  const jenis_laporan = field('jenis_laporan', 'jenis laporan', 20);
  const kategori = field('kategori', 'kategori', 60);
  const kecamatan = field('kecamatan', 'kecamatan', 60);

  if (
      !types.includes(jenis_laporan) ||
      !districts.includes(kecamatan) ||
      !categories.includes(kategori)
  ) {
    throw problem(
        'Pilih jenis, kategori, dan kecamatan dari pilihan yang tersedia.'
    );
  }

  const kelurahan = field('kelurahan', 'kelurahan', 80, true);
  if (kelurahan && !villagesByDistrict[kecamatan].includes(kelurahan)) {
    throw problem('Pilih kelurahan yang sesuai dengan kecamatan.');
  }

  const stamp = field('waktu_kejadian', 'waktu kejadian', 16);
  const waktu_kejadian = new Date(stamp + ':00+07:00');

  if (
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(stamp) ||
      Number.isNaN(+waktu_kejadian) ||
      new Date(+waktu_kejadian + 7 * 3600000)
          .toISOString()
          .slice(0, 16) !== stamp
  ) {
    throw problem('Isi tanggal dan jam kejadian yang valid dalam WIB.');
  }

  return {
    jenis_laporan,
    kategori,
    nama_barang: field('nama_barang', 'nama barang', 80),
    warna: field('warna', 'warna', 60),
    deskripsi: field('deskripsi', 'deskripsi umum', 600),
    ciri_khusus: field('ciri_khusus', 'ciri khusus', 600, true),

    lokasi: {
      kota: 'Malang',
      kecamatan,
      kelurahan
    },

    waktu_kejadian
  };
}

function graphProps(doc) {
  return {
    id: String(doc._id),
    jenis: doc.jenis_laporan,
    nama: normalize(doc.nama_barang),
    kategori: normalize(doc.kategori),
    warna: normalize(doc.warna),
    kecamatan: normalize(doc.lokasi?.kecamatan),
    waktu: new Date(doc.waktu_kejadian).toISOString()
  };
}

function publicReport(d) {
  const status = Object.values(states).includes(d.status)
      ? d.status
      : states.active;

  return {
    id: String(d._id),
    jenis: d.jenis_laporan,
    nama: d.nama_barang || 'Barang',
    kategori: d.kategori,
    warna: d.warna,
    deskripsi: d.deskripsi,
    kecamatan: d.lokasi?.kecamatan,
    kelurahan: d.lokasi?.kelurahan,
    waktu: d.waktu_kejadian,
    status,
    pending: d.syncPending === true || d.statusCachePending === true
  };
}

function makeId() {
  return 'LAP-' + crypto.randomUUID().toUpperCase();
}

function formatDate(d) {
  const t = new Date(d);

  if (Number.isNaN(+t)) {
    return 'Waktu belum tersedia';
  }

  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(t) + ' WIB';
}

module.exports = {
  districts,
  villagesByDistrict,
  categories,
  types,
  states,
  problem,
  normalize,
  safeRegex,
  parseReport,
  graphProps,
  publicReport,
  makeId,
  formatDate
};
