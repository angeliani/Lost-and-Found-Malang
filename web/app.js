const express = require('express');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');

const {
  districts,
  villagesByDistrict,
  categories,
  types,
  states,
  problem,
  parseReport,
  makeId
} = require('./domain');

const route = fn => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

const digest = s =>
    crypto.createHash('sha256').update(String(s)).digest();

const safeEqual = (a, b) =>
    crypto.timingSafeEqual(digest(a), digest(b));

function cookie(req, name) {
  const part = (req.headers.cookie || '')
      .split(';')
      .map(s => s.trim())
      .find(s => s.startsWith(name + '='));

  return part ? part.slice(name.length + 1) : '';
}

function createApp(store, config) {
  const app = express();
  const uploadDir = config.uploadDir;
  const formSecret = crypto.randomBytes(32);

  const sign = id =>
      crypto.createHmac('sha256', formSecret)
          .update(id)
          .digest('hex');

  app.disable('x-powered-by');

  app.use(
      '/assets',
      express.static(path.join(__dirname, 'public'))
  );

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Cache-Control', 'no-store');

    res.set(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    );

    res.locals.staff = false;

    if (req.method === 'POST') {
      const origin = req.get('origin');

      if (
          req.get('sec-fetch-site') === 'cross-site' ||
          (origin && origin !== req.protocol + '://' + req.get('host'))
      ) {
        return next(
            problem('Permintaan dari halaman lain ditolak.', 403)
        );
      }
    }

    next();
  });

  app.use(
      express.urlencoded({
        extended: false,
        limit: '16kb'
      })
  );

  app.use(route(async (req, res, next) => {
    const token = cookie(req, 'temu_session');

    if (/^[a-f0-9]{64}$/.test(token)) {
      try {
        res.locals.staff =
            await store.redis.get(
                'sesi:' + digest(token).toString('hex')
            ) === config.user;
      } catch {
        if (/^\/(api\/)?petugas(\/|$)/.test(req.path)) {
          throw problem(
              'Sesi petugas belum tersedia. Coba lagi.',
              503
          );
        }
      }
    }

    next();
  }));

  const staffOnly = (req, res, next) =>
      res.locals.staff
          ? next()
          : (
              req.method === 'GET' &&
              !req.path.startsWith('/api/') &&
              !req.path.endsWith('/foto')
                  ? res.redirect('/petugas/masuk')
                  : next(problem('Akses khusus petugas.', 403))
          );

  const page = (req, res) =>
      res.sendFile(
          path.join(__dirname, 'index.html'),
          { cacheControl: false }
      );

  app.get(['/', '/laporan/baru', '/laporan/:id'], page);

  app.get(
      ['/petugas', '/petugas/laporan/:id'],
      staffOnly,
      page
  );

  app.get('/petugas/masuk', (req, res) =>
      res.locals.staff
          ? res.redirect('/petugas')
          : page(req, res)
  );

  app.get('/api/config', (req, res) =>
      res.json({
        districts,
        villagesByDistrict,
        categories,
        types,
        states,
        staff: res.locals.staff
      })
  );

  function formToken() {
    const token = makeId();

    return {
      token,
      signature: sign(token)
    };
  }

  app.get('/api/form', (req, res) =>
      res.json(formToken())
  );

  const list = route(async (req, res) => {
    const filters = Object.fromEntries(
        ['q', 'jenis', 'kategori', 'kecamatan']
            .map(k => [
              k,
              String(req.query[k] || '').trim().slice(0, 90)
            ])
    );

    const result = await store.list({
      ...filters,
      page: Math.floor(Number(req.query.page)) || 1
    });

    res.json({
      ...result,
      filters
    });
  });

  app.get('/api/laporan', list);
  app.get('/api/petugas/laporan', staffOnly, list);

  app.post(
      '/laporan',
      express.raw({
        type: 'multipart/form-data',
        limit: '2300kb'
      }),
      route(async (req, res) => {
        if (!Buffer.isBuffer(req.body)) {
          throw problem('Format formulir tidak sesuai.');
        }

        let form;

        try {
          form = await new Response(req.body, {
            headers: {
              'Content-Type': req.get('content-type')
            }
          }).formData();
        } catch {
          throw problem('Formulir tidak dapat dibaca.');
        }

        const values = Object.fromEntries(
            [...form].filter(([k, v]) => typeof v === 'string')
        );

        const id = values.token || '';

        if (
            !/^LAP-[0-9A-F-]{36}$/.test(id) ||
            !safeEqual(sign(id), values.signature)
        ) {
          return res.status(400).json({
            ...formToken(),
            message: 'Form sudah kedaluwarsa. Periksa isian lalu kirim kembali.'
          });
        }

        const doc = parseReport(form);

        let photo;
        const file = form.get('foto');

        if (file && typeof file !== 'string' && file.size) {
          if (file.size > 2 * 1024 * 1024) {
            throw problem(
                'Ukuran foto maksimal 2 MB. Pilih ulang foto.'
            );
          }

          const bytes = Buffer.from(await file.arrayBuffer());

          const png = bytes.subarray(0, 8).equals(
              Buffer.from('89504e470d0a1a0a', 'hex')
          );

          const jpg = bytes.subarray(0, 3).equals(
              Buffer.from('ffd8ff', 'hex')
          );

          if (!png && !jpg) {
            throw problem('Pilih foto JPG atau PNG.');
          }

          photo = {
            bytes,
            filename: crypto.randomUUID() + (png ? '.png' : '.jpg')
          };
        }

        const existing = await store.get(id);

        if (!existing) {
          if (photo) {
            await fs.mkdir(uploadDir, {
              recursive: true
            });

            await fs.writeFile(
                path.join(uploadDir, photo.filename),
                photo.bytes,
                { flag: 'wx' }
            );

            doc.foto = photo.filename;
          }

          try {
            const created = await store.create({
              ...doc,
              _id: id,
              createdAt: new Date()
            });

            if (!created && photo) {
              await fs.unlink(
                  path.join(uploadDir, photo.filename)
              );
            }
          } catch (e) {
            // A write can succeed before the acknowledgement reaches the app.
            const saved = await store.get(id);

            if (photo && saved?.foto !== photo.filename) {
              await fs.unlink(
                  path.join(uploadDir, photo.filename)
              ).catch(() => {});
            }

            if (!saved) throw e;
          }
        }

        res.redirect(303, '/laporan/' + id + '?baru=1');
      })
  );

  app.get('/api/laporan/:id', route(async (req, res) => {
    const { report, candidates } =
        await store.detail(req.params.id);

    res.json({
      report,
      candidates
    });
  }));

  app.post('/petugas/masuk', route(async (req, res) => {
    const key = 'login:' + digest(req.ip).toString('hex');

    const count = await store.redis.incr(key);

    if (count === 1) {
      await store.redis.expire(key, 300);
    }

    if (count > 15) {
      throw problem(
          'Terlalu banyak percobaan. Coba kembali dalam lima menit.',
          429
      );
    }

    if (
        !safeEqual(config.user, req.body.user) ||
        !safeEqual(config.password, req.body.password)
    ) {
      throw problem('Nama pengguna atau kata sandi keliru.', 401);
    }

    await store.redis.del(key);

    const token = crypto.randomBytes(32).toString('hex');

    await store.redis.set(
        'sesi:' + digest(token).toString('hex'),
        config.user,
        { EX: 14400 }
    );

    res.cookie('temu_session', token, {
      httpOnly: true,
      sameSite: 'strict',
      maxAge: 14400000,
      path: '/'
    });

    res.redirect(303, '/petugas');
  }));

  app.post(
      '/petugas/keluar',
      staffOnly,
      route(async (req, res) => {
        await store.redis.del(
            'sesi:' + digest(cookie(req, 'temu_session')).toString('hex')
        );

        res.clearCookie('temu_session', {
          path: '/'
        }).redirect(303, '/');
      })
  );

  app.get(
      '/petugas/:id/foto',
      staffOnly,
      route(async (req, res) => {
        const d = await store.get(req.params.id);

        if (!/^[0-9a-f-]{36}\.(png|jpg)$/.test(d?.foto || '')) {
          throw problem('Foto belum tersedia.', 404);
        }

        await fs.access(
            path.join(uploadDir, d.foto)
        ).catch(() => {
          throw problem('File foto belum tersedia.', 404);
        });

        res.sendFile(d.foto, {
          root: uploadDir,
          cacheControl: false
        });
      })
  );

  app.get(
      '/api/petugas/laporan/:id',
      staffOnly,
      route(async (req, res) => {
        const { report, candidates, raw } =
            await store.detail(req.params.id);

        const {
          ciri_khusus,
          receivedAt,
          returnedAt,
          pairId
        } = raw;

        res.json({
          report,
          candidates,
          verification: {
            ciri_khusus,
            receivedAt,
            returnedAt,
            pairId,
            hasPhoto: /^[0-9a-f-]{36}\.(png|jpg)$/.test(raw.foto || '')
          }
        });
      })
  );

  app.post(
      '/petugas/laporan/:id',
      staffOnly,
      route(async (req, res) => {
        if (
            req.body.tindakan === 'serahkan' &&
            req.body.konfirmasi !== 'ya'
        ) {
          throw problem(
              'Konfirmasi verifikasi dan serah-terima barang dahulu.'
          );
        }

        await store.action(
            req.params.id,
            req.body.tindakan,
            String(req.body.pasangan || ''),
            config.user
        );

        res.redirect(
            303,
            '/petugas/laporan/' +
            encodeURIComponent(req.params.id) +
            '?ok=1'
        );
      })
  );

  app.use((req, res, next) =>
      next(problem('Halaman tidak ditemukan.', 404))
  );

  app.use((e, req, res, next) => {
    if (res.headersSent) return next(e);

    const status = Number(e.status) || 503;

    if (status >= 500) {
      console.error(e.message);
    }

    res.status(status).json({
      message: status === 413
          ? 'Foto terlalu besar. Pilih file maksimal 2 MB.'
          : (
              status >= 500
                  ? 'Layanan data belum siap. Coba kembali sebentar lagi.'
                  : e.message
          )
    });
  });

  return app;
}

let vercelAppPromise;

async function vercelHandler(req, res) {
  if (!vercelAppPromise) {
    const { openStore } = require('./store');
    vercelAppPromise = openStore()
      .then((store) =>
        createApp(store, {
          user: process.env.STAFF_USER,
          password: process.env.STAFF_PASSWORD,
          uploadDir: '/tmp/photos',
        })
      )
      .catch((err) => {
        vercelAppPromise = null;
        throw err;
      });
  }
  const app = await vercelAppPromise;
  return app(req, res);
}

vercelHandler.createApp = createApp;
module.exports = vercelHandler;

