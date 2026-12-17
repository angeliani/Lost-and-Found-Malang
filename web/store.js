
const { MongoClient, ObjectId } = require('mongodb');
const { createClient } = require('redis');
const neo4j = require('neo4j-driver');
const {
  states: S,
  publicReport,
  graphProps,
  safeRegex,
  problem
} = require('./domain');

const graphWrite = `
    MERGE (a:Laporan {id:$id})
    SET a.jenis=$jenis, a.nama=$nama, a.warna=$warna, a.waktu=$waktu, a.kecamatan=$kecamatan
    MERGE (c:Kategori {nama:$kategori})
    MERGE (a)-[:MEMILIKI_KATEGORI]->(c)
    MERGE (l:Lokasi {kecamatan:$kecamatan})
    MERGE (a)-[:TERJADI_DI]->(l)
    WITH a,c,l
    MATCH (a)-[:MEMILIKI_KATEGORI]->(c)<-[:MEMILIKI_KATEGORI]-(b:Laporan)-[:TERJADI_DI]->(l)
    WHERE a.jenis <> b.jenis AND a.nama = b.nama AND a.nama <> '' AND c.nama <> ''
    WITH CASE WHEN a.jenis='kehilangan' THEN a ELSE b END AS hilang,
         CASE WHEN a.jenis='penemuan' THEN a ELSE b END AS temuan
    WHERE hilang.waktu <= temuan.waktu
    MERGE (hilang)-[:BERPOTENSI_COCOK]->(temuan)
`;

const related = 'MATCH (:Laporan {id:$id})-[:BERPOTENSI_COCOK]-(b:Laporan) RETURN b.id AS id';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function idFilter(id) {
  return /^[a-f\d]{24}$/i.test(id)
      ? { $in: [id, new ObjectId(id)] }
      : id;
}

function shardFilter(d) {
  return {
    _id: d._id,
    'lokasi.kecamatan': d.lokasi.kecamatan,
    waktu_kejadian: d.waktu_kejadian
  };
}

async function openStore() {
  const mongo = new MongoClient(process.env.MONGO_URL, {
    serverSelectionTimeoutMS: 5000
  });

  await mongo.connect();

  const reports = mongo.db('lost_found').collection('laporan');

  const redis = createClient({
    url: process.env.REDIS_URL,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 3000,
      reconnectStrategy: n => Math.min(3000, 250 * (n + 1))
    }
  });

  redis.on('error', e => console.error('Redis:', e.message));
  redis.connect().catch(e => console.error('Redis:', e.message));

  const graph = neo4j.driver(
      process.env.NEO4J_URI,
      neo4j.auth.basic('neo4j', process.env.NEO4J_PASSWORD),
      {
        connectionTimeout: 3000,
        connectionAcquisitionTimeout: 5000,
        maxTransactionRetryTime: 2000
      }
  );

  let graphReady = false;

  async function query(statement, params = {}) {
    const result = await graph.executeQuery(statement, params, {
      database: 'neo4j'
    });

    return result.records;
  }

  async function ensureGraph() {
    if (graphReady) return;

    for (const [label, key] of [
      ['Laporan', 'id'],
      ['Lokasi', 'kecamatan'],
      ['Kategori', 'nama']
    ]) {
      await query(
          'CREATE CONSTRAINT IF NOT EXISTS FOR (n:' +
          label +
          ') REQUIRE n.' +
          key +
          ' IS UNIQUE'
      );
    }

    graphReady = true;
  }

  const get = (id, opts = {}) =>
      reports.findOne({ _id: idFilter(id) }, opts);

  async function neighbors(id) {
    return (await query(related, { id }))
        .map(row => row.get('id'));
  }

  async function eligible(d) {
    if (d.status === S.done) return [];

    const ids = d.pairId
        ? [d.pairId]
        : await neighbors(String(d._id));

    if (!ids.length) return [];

    const keys = ids.flatMap(id => {
      const x = idFilter(id);
      return x.$in || [id];
    });

    return reports.find({
      _id: { $in: keys },
      status: { $ne: S.done },
      $or: [
        { pairId: null },
        { pairId: String(d._id) }
      ]
    }).toArray();
  }

  // One local web instance serializes mutations and retries derived writes in order.
  let tail = Promise.resolve();

  function serialized(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});

    return result;
  }

  async function sync(d) {
    await ensureGraph();

    const id = String(d._id);

    await query(graphWrite, graphProps(d));

    const affected = [id, ...await neighbors(id)];

    for (const otherId of affected) {
      const report = await get(otherId);

      if (!report) continue;

      let status = report.status;

      if (![S.verifying, S.done].includes(status)) {
        status = (await eligible(report)).length
            ? S.candidate
            : S.active;
      }

      await reports.updateOne(
          shardFilter(report),
          {
            $set: {
              status,
              statusCachePending: true
            }
          }
      );

      await redis.set('status:' + otherId, status);

      await reports.updateOne(
          shardFilter(report),
          {
            $set: {
              statusCachePending: false
            }
          }
      );
    }

    await reports.updateOne(
        shardFilter(d),
        {
          $set: {
            syncPending: false,
            syncedVersion: 1
          }
        }
    );
  }

  async function trySync(d) {
    try {
      await sync(d);
      return true;
    } catch (e) {
      console.error(
          'Sinkronisasi tertunda:',
          String(d._id),
          e.message
      );

      return false;
    }
  }

  let busy = false;

  async function repair() {
    if (busy) return;

    busy = true;

    try {
      await serialized(async () => {
        const cursor = reports.find({
          $or: [
            { syncPending: true },
            { statusCachePending: true },
            { syncedVersion: { $ne: 1 } }
          ],
          jenis_laporan: {
            $in: ['kehilangan', 'penemuan']
          },
          waktu_kejadian: {
            $type: 'date'
          },
          'lokasi.kecamatan': {
            $type: 'string'
          }
        }).limit(20);

        for await (const d of cursor) {
          if (!await trySync(d)) break;
        }
      });
    } catch (e) {
      console.error('Sinkronisasi:', e.message);
    } finally {
      busy = false;
    }
  }

  const interval = setInterval(repair, 10000);

  repair();

  async function list(filters = {}) {
    const q = {};

    if (filters.jenis) {
      q.jenis_laporan = filters.jenis;
    }

    if (filters.kategori) {
      q.kategori = filters.kategori;
    }

    if (filters.kecamatan) {
      q['lokasi.kecamatan'] = filters.kecamatan;
    }

    if (filters.q) {
      q.$or = ['nama_barang', '_id'].map(k => ({
        [k]: {
          $regex: safeRegex(filters.q),
          $options: 'i'
        }
      }));
    }

    const page = Math.max(
        1,
        Math.min(100000, Number(filters.page) || 1)
    );

    const total = await reports.countDocuments(q);

    const docs = await reports.find(q)
        .sort({ waktu_kejadian: -1, _id: 1 })
        .skip((page - 1) * 18)
        .limit(18)
        .toArray();

    const items = docs.map(publicReport);

    if (items.length) {
      try {
        const cached = await redis.mGet(
            items.map(item => 'status:' + item.id)
        );

        items.forEach((item, i) => {
          if (
              !item.pending &&
              Object.values(S).includes(cached[i])
          ) {
            item.status = cached[i];
          }
        });
      } catch {
        for (const item of items) {
          item.pending = true;
        }
      }
    }

    return { items, total, page };
  }

  async function detail(id) {
    const d = await get(id);

    if (!d) {
      throw problem('Laporan tidak ditemukan.', 404);
    }

    const report = publicReport(d);

    try {
      const cached = await redis.get('status:' + id);

      if (
          !report.pending &&
          Object.values(S).includes(cached)
      ) {
        report.status = cached;
      }
    } catch {
      report.pending = true;
    }

    let candidates = [];

    try {
      candidates = (await eligible(d)).map(publicReport);
    } catch {
      report.pending = true;
    }

    return { report, candidates, raw: d };
  }

  async function create(doc) {
    return serialized(async () => {
      // The unique _id index is local to each shard in this collection.
      if (await get(doc._id)) return false;

      await reports.insertOne({
        ...doc,
        status: S.active,
        syncPending: true
      });

      await trySync(doc);

      return true;
    });
  }

  async function action(id, operation, otherId, officer) {
    return serialized(async () => {
      const d = await get(id);

      if (!d) {
        throw problem('Laporan tidak ditemukan.', 404);
      }

      if (operation === 'terima') {
        if (d.jenis_laporan !== 'penemuan') {
          throw problem('Penerimaan khusus laporan penemuan.');
        }

        if (!d.receivedAt) {
          await reports.updateOne(
              shardFilter(d),
              {
                $set: {
                  receivedAt: new Date(),
                  receivedBy: officer
                }
              }
          );
        }

        return;
      }

      if (!['verifikasi', 'serahkan'].includes(operation) || otherId === id) {
        throw problem('Tindakan tidak valid.');
      }

      const other = await get(otherId);

      if (!other || d.jenis_laporan === other.jenis_laporan) {
        throw problem('Pasangan laporan tidak valid.');
      }

      if (
          operation === 'verifikasi' &&
          !(await neighbors(id)).includes(otherId)
      ) {
        throw problem('Pasangan ini belum menjadi kandidat.');
      }

      const mongoSession = mongo.startSession();

      try {
        await mongoSession.withTransaction(async () => {
          const a = await get(id, { session: mongoSession });
          const b = await get(otherId, { session: mongoSession });

          if (!a || !b) {
            throw problem('Pasangan laporan tidak ditemukan.', 404);
          }

          const found = a.jenis_laporan === 'penemuan'
              ? a
              : b;

          if (!found.receivedAt) {
            throw problem(
                'Catat penerimaan barang di Pos terlebih dahulu.',
                409
            );
          }

          const paired = a.pairId === otherId && b.pairId === id;

          const next = operation === 'verifikasi'
              ? S.verifying
              : S.done;

          if (paired && a.status === next && b.status === next) {
            return;
          }

          if (
              next === S.verifying &&
              [a, b].some(x => x.pairId || x.status === S.done)
          ) {
            throw problem('Salah satu laporan sudah dipasangkan.', 409);
          }

          if (
              next === S.done &&
              (!paired || [a, b].some(x => x.status !== S.verifying))
          ) {
            throw problem(
                'Mulai verifikasi untuk pasangan ini dahulu.',
                409
            );
          }

          const stamp = next === S.done
              ? {
                returnedAt: new Date(),
                returnedBy: officer
              }
              : {
                verificationAt: new Date(),
                verifiedBy: officer
              };

          for (const [x, partner] of [[a, otherId], [b, id]]) {
            await reports.updateOne(
                shardFilter(x),
                {
                  $set: {
                    status: next,
                    pairId: partner,
                    syncPending: true,
                    ...stamp
                  }
                },
                { session: mongoSession }
            );
          }
        });
      } finally {
        await mongoSession.endSession();
      }

      for (const key of [id, otherId]) {
        const updated = await get(key);
        await trySync(updated);
      }
    });
  }

  return {
    list,
    detail,
    create,
    action,
    get,
    redis,

    async close() {
      clearInterval(interval);
      await tail;

      await Promise.allSettled([
        mongo.close(),
        graph.close(),
        redis.disconnect()
      ]);
    }
  };
}

module.exports = { openStore, delay };
