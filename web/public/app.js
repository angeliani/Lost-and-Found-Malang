const main = document.querySelector('main');
const path = location.pathname.replace(/\/$/, '') || '/';
const query = new URLSearchParams(location.search);
const panel = path.startsWith('/petugas');
const home = panel ? '/petugas' : '/';
const detailPath = panel ? '/petugas/laporan/' : '/laporan/';

function element(tag, text, className) {
  const node = document.createElement(tag);

  if (text != null) node.textContent = text;
  if (className) node.className = className;

  return node;
}

function link(text, href, className) {
  const a = element('a', text, className);
  a.href = href;

  return a;
}

function showTemplate(id) {
  main.append(document.getElementById(id).content.cloneNode(true));
}

function title(text) {
  document.title = text + ' · Lost & Found';
}

function date(value) {
  const d = new Date(value);

  if (Number.isNaN(+d)) return 'Waktu belum tersedia';

  return d.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }) + ' WIB';
}

async function get(url) {
  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok) throw new Error(data.message);

  return data;
}

function options(select, values) {
  for (const value of values) {
    select.add(new Option(value, value));
  }
}

function badge(report) {
  const found = report.jenis === 'penemuan';

  return element(
      'span',
      found ? 'Ditemukan' : 'Hilang',
      found ? 'type found' : 'type lost'
  );
}

function reportLink(id) {
  return detailPath + encodeURIComponent(id);
}

async function list(config) {
  const api = panel ? '/api/petugas/laporan' : '/api/laporan';
  const { items, total, page, filters } = await get(api + location.search);

  title(panel ? 'Panel petugas' : 'Daftar laporan');
  showTemplate(panel ? 'panel' : 'hero');
  showTemplate('directory');

  const directory = main.querySelector('.directory');

  directory.querySelector('h2').textContent = panel
      ? 'Laporan di pos'
      : 'Daftar laporan';

  directory.querySelector('.count').textContent = total + ' laporan';

  const form = directory.querySelector('form');

  options(form.elements.jenis, config.types);
  options(form.elements.kategori, config.categories);
  options(form.elements.kecamatan, config.districts);

  for (const [key, value] of Object.entries(filters)) {
    form.elements[key].value = value;
  }

  const filtered = Object.values(filters).some(Boolean);

  if (filtered) {
    directory.append(link('Hapus filter', home, 'textlink reset'));
  }

  if (items.length) {
    const cards = element('div', null, 'cards');

    for (const r of items) {
      const card = link('', reportLink(r.id), 'card');
      const top = element('div', null, 'split');
      const bottom = element('div', null, 'card-bottom');

      top.append(badge(r), element('span', '↗', 'arrow'));
      bottom.append(element('span', r.status, 'status'));

      card.append(
          top,
          element('p', r.kategori, 'meta'),
          element('h3', r.nama),
          element('p', r.kecamatan + ' · ' + date(r.waktu), 'where'),
          bottom
      );

      cards.append(card);
    }

    directory.append(cards);
  } else {
    const empty = element('div', null, 'empty');

    empty.append(
        element('span', null, 'lens'),
        element(
            'h3',
            filtered
                ? 'Belum ada laporan yang sesuai'
                : 'Belum ada laporan'
        ),
        element(
            'p',
            filtered
                ? 'Coba nama barang lain atau hapus filter pencarian.'
                : 'Barang hilang atau menemukan sesuatu? Mulai dengan membuat laporan pertama.'
        ),
        link(
            filtered ? 'Tampilkan semua laporan' : 'Buat laporan',
            filtered ? home : '/laporan/baru',
            'textlink'
        )
    );

    directory.append(empty);
  }

  if (total > 18 || page > 1) {
    const paging = element('nav', null, 'paging');

    paging.setAttribute('aria-label', 'Halaman laporan');

    const pageUrl = n => '?' + new URLSearchParams({ ...filters, page: n });

    if (page > 1) {
      paging.append(link('← Sebelumnya', pageUrl(page - 1)));
    }

    paging.append(element('span', 'Halaman ' + page));

    if (page * 18 < total) {
      paging.append(link('Berikutnya →', pageUrl(page + 1)));
    }

    directory.append(paging);
  }
}

function actionForm(box, action, label, pairId) {
  const form = element('form', null, 'action');

  form.method = 'post';

  if (pairId) {
    const input = element('input');

    Object.assign(input, {
      type: 'hidden',
      name: 'pasangan',
      value: pairId
    });

    form.append(input);
  }

  if (action === 'serahkan') {
    const check = element('label', null, 'check');
    const input = element('input');

    Object.assign(input, {
      type: 'checkbox',
      name: 'konfirmasi',
      value: 'ya',
      required: true
    });

    check.append(
        input,
        ' Ciri barang dan identitas sudah diverifikasi, dan barang sudah diserahkan.'
    );

    form.append(check);
  }

  if (action === 'verifikasi') {
    form.append(element('small', 'Pasangan · ' + pairId));
  }

  const button = element('button', label, 'button');

  Object.assign(button, {
    name: 'tindakan',
    value: action
  });

  form.append(button);
  box.append(form);
}

function staffDetail(r, candidates, v, states) {
  const box = element('section', null, 'sheet staffbox');

  const special = Array.isArray(v.ciri_khusus)
      ? v.ciri_khusus.join(', ')
      : v.ciri_khusus;

  box.append(
      element('h2', 'Verifikasi petugas'),
      element('p', 'Ciri khusus · ' + (special || 'Belum diisi'))
  );

  if (v.hasPhoto) {
    box.append(
        link(
            'Buka foto privat ↗',
            '/petugas/' + encodeURIComponent(r.id) + '/foto',
            'textlink'
        )
    );
  }

  if (r.jenis === 'penemuan') {
    if (v.receivedAt) {
      box.append(
          element('p', 'Barang diterima di Pos pada ' + date(v.receivedAt) + '.')
      );
    } else {
      actionForm(box, 'terima', 'Catat penerimaan di Pos');
    }
  }

  if (r.status === states.done) {
    box.append(
        element('p', 'Serah-terima tercatat ' + date(v.returnedAt) + '.')
    );
  } else if (r.status === states.verifying && v.pairId) {
    actionForm(box, 'serahkan', 'Konfirmasi pengembalian', v.pairId);
  } else {
    for (const c of candidates) {
      actionForm(box, 'verifikasi', 'Mulai verifikasi pasangan', c.id);
    }
  }

  main.append(box);
}

async function detail(config) {
  const { report: r, candidates, verification } = await get('/api' + path);

  title(r.nama);
  showTemplate('detail');

  const back = main.querySelector('.back');

  back.href = home;
  back.textContent = panel
      ? '← Meja layanan'
      : '← Daftar laporan';

  const notice = panel && query.has('ok')
      ? 'Tindakan petugas tersimpan.'
      : (
          !panel && query.get('baru') === '1'
              ? 'Laporan tersimpan. Simpan ID laporan ini untuk mencarinya kembali.'
              : ''
      );

  if (notice) {
    const message = element('p', notice, 'notice');

    message.setAttribute('role', 'status');
    back.after(message);
  }

  main.querySelector('.pillrow').append(
      badge(r),
      element('span', r.status, 'status')
  );

  main.querySelector('h1').textContent = r.nama;
  main.querySelector('.id').textContent = 'ID laporan · ' + r.id;

  const dl = main.querySelector('dl');

  for (const [label, value] of Object.entries({
    Kategori: r.kategori,
    Warna: r.warna,
    Kecamatan: r.kecamatan,
    Kelurahan: r.kelurahan,
    'Waktu kejadian': date(r.waktu)
  })) {
    dl.append(
        element('dt', label),
        element('dd', value || '-')
    );
  }

  main.querySelector('.prose').textContent =
      r.deskripsi || 'Belum ada deskripsi.';

  const done = r.status === config.states.done;

  if (r.jenis === 'penemuan' && !done) {
    main.querySelector('article').append(
        element(
            'div',
            'Barang temuan perlu diserahkan ke Petugas Pos Lost & Found.',
            'callout'
        )
    );
  }

  const box = main.querySelector('aside');

  if (r.pending) {
    box.append(
        element('p', 'Sinkronisasi sedang menunggu layanan data.', 'callout')
    );
  }

  box.append(
      element(
          'p',
          done
              ? 'Barang sudah diserahkan kepada pemilik.'
              : candidates.length
                  ? 'Kategori, nama, dan kecamatan cocok. Waktu penemuan sesuai dengan waktu kehilangan.'
                  : 'Belum ada pasangan laporan yang sesuai.'
      )
  );

  if (!done) {
    for (const c of candidates) {
      const a = link('', reportLink(c.id), 'match');

      a.append(
          element('strong', c.nama + ' ↗'),
          element('br'),
          c.kecamatan + ' · ' + date(c.waktu)
      );

      box.append(a);
    }
  }

  if (verification) {
    staffDetail(r, candidates, verification, config.states);
  }
}

async function start() {
  const config = await get('/api/config');
  const nav = document.querySelector('nav');

  nav.querySelector('[href="/petugas"]').textContent = config.staff
      ? 'Panel petugas'
      : 'Akses petugas';

  if (path !== '/laporan/baru') {
    nav.querySelector('[href="' + home + '"]').classList.add('current');
  }

  main.replaceChildren();

  if (path === '/' || path === '/petugas') {
    return list(config);
  }

  if (path === '/petugas/masuk') {
    title('Masuk petugas');
    return showTemplate('login');
  }

  if (path === '/laporan/baru') {
    const credentials = await get('/api/form');

    title('Buat laporan');
    showTemplate('form');

    const fields = main.querySelector('form').elements;

    options(fields.kategori, config.categories);
    options(fields.kecamatan, config.districts);

    fields.kecamatan.addEventListener('change', () => {
      const district = fields.kecamatan.value;
      const villages = config.villagesByDistrict[district] || [];

      fields.kelurahan.replaceChildren(
          new Option(
              district ? 'Pilih kelurahan' : 'Pilih kecamatan dulu',
              ''
          )
      );

      options(fields.kelurahan, villages);
      fields.kelurahan.disabled = !district;
    });

    fields.jenis_laporan.value = query.get('jenis') === 'penemuan'
        ? 'penemuan'
        : 'kehilangan';

    fields.token.value = credentials.token;
    fields.signature.value = credentials.signature;

    return;
  }

  return detail(config);
}

main.addEventListener('submit', async event => {
  const form = event.target;

  if (form.method !== 'post') return;

  event.preventDefault();

  const data = new FormData(form, event.submitter);
  const button = event.submitter;

  if (button) button.disabled = true;

  try {
    const body = form.enctype === 'multipart/form-data'
        ? data
        : new URLSearchParams(data);

    const response = await fetch(form.action, {
      method: 'POST',
      body
    });

    if (response.redirected && response.ok) {
      location.assign(response.url);
      return;
    }

    const result = await response.json();

    if (result.token) {
      form.elements.token.value = result.token;
      form.elements.signature.value = result.signature;
    }

    throw new Error(result.message || 'Permintaan tidak berhasil.');
  } catch (error) {
    let alert = form.querySelector('[role="alert"]');

    if (!alert) {
      alert = element('p', null, 'alert');
      alert.setAttribute('role', 'alert');
      form.prepend(alert);
    }

    alert.textContent = error.message;
    alert.scrollIntoView({ block: 'nearest' });

    if (button) button.disabled = false;
  }
});

start().catch(error => {
  title('Permintaan belum selesai');

  const message = element('p', error.message, 'alert');

  message.setAttribute('role', 'alert');

  main.replaceChildren(
      element('h1', 'Permintaan belum selesai'),
      message,
      link('Kembali ke daftar laporan', '/', 'button')
  );
});
