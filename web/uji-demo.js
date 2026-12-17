// Dijalankan secara eksplisit. Dua laporan demo akan tersimpan di database.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

async function runDemo(base, user, password, checkData = async () => {}) {
  const name = 'Laptop uji ' + randomUUID().slice(0,8);
  let sessionCookie = '';
  async function request(url, options = {}) {
    const response = await fetch(base+url, { redirect:'manual', ...options,
      headers:{ ...(sessionCookie ? {cookie:sessionCookie}:{}), ...options.headers } });
    return { response, text:await response.text() };
  }
  async function getJson(url) {
    const {response,text} = await request(url);
    assert.equal(response.status,200,'Gagal mengambil '+url);
    return JSON.parse(text);
  }
  async function waitForStatus(id, status) {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const data = await getJson('/api/laporan/'+id);
      if (data.report.status === status && !data.report.pending) return data;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('Status '+status+' belum tersinkron untuk '+id+'. Periksa log web dan database.');
  }
  async function create(jenis, time) {
    const form = await getJson('/api/form');
    const data = new FormData();
    for (const key of ['token','signature']) {
      assert.ok(form[key], 'Form tidak memiliki '+key);
      data.set(key,form[key]);
    }
    const fields = {jenis_laporan:jenis,nama_barang:name,kategori:'Elektronik', warna:'Abu-abu',
      kecamatan:'Lowokwaru',kelurahan:'Ketawanggede',waktu_kejadian:time,
      deskripsi:'Laptop abu-abu di sekitar kampus.',ciri_khusus:'Stiker privat berbentuk segitiga'};
    for (const [k,v] of Object.entries(fields)) data.set(k,v);
    if(jenis==='penemuan') {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+y4hcAAAAASUVORK5CYII=','base64');
      data.set('foto', new Blob([png],{type:'image/png'}),'demo.png');
    }
    const saved = await request('/laporan',{method:'POST',body:data});
    assert.equal(saved.response.status,303,'Gagal menyimpan laporan: '+saved.text.slice(-240));
    if (jenis==='kehilangan') {
      const repeated = await request('/laporan',{method:'POST',body:data});
      assert.equal(repeated.response.status,303);
      assert.equal(repeated.response.headers.get('location'),saved.response.headers.get('location'));
    }
    return data.get('token');
  }
  const lost = await create('kehilangan','2026-10-31T23:59');
  const first = await waitForStatus(lost,'Aktif');
  assert.ok(!JSON.stringify(first).includes('Stiker privat'));
  assert.equal((await request('/api/petugas/laporan/'+lost)).response.status,403);
  await checkData('awal',lost);
  const found = await create('penemuan','2026-11-01T00:00');
  console.log('ID kehilangan:',lost,'| ID penemuan:',found);
  const match = await waitForStatus(lost,'Berpotensi Cocok');
  assert.ok(match.candidates.some(report=>report.id===found), 'Kandidat belum tersedia');
  assert.equal((await request('/petugas/'+found+'/foto')).response.status,403);
  await checkData('cocok',lost,found);
  const login = await request('/petugas/masuk',{method:'POST',body:new URLSearchParams({user,password})});
  assert.equal(login.response.status,303,'Login gagal');
  sessionCookie = login.response.headers.get('set-cookie').split(';')[0];
  assert.ok(Array.isArray((await getJson('/api/petugas/laporan')).items));
  const privateDetail = await getJson('/api/petugas/laporan/'+found);
  assert.equal(privateDetail.verification.ciri_khusus,'Stiker privat berbentuk segitiga');
  assert.equal(privateDetail.verification.hasPhoto,true);
  assert.equal((await request('/petugas/'+found+'/foto')).response.status,200);
  async function action(id,tindakan,extra={}) {
    const result = await request('/petugas/laporan/'+id, {method:'POST',body:new URLSearchParams({tindakan,...extra})});
    return result.response.status;
  }
  assert.equal(await action(lost,'serahkan',{pasangan:found,konfirmasi:'ya'}),409);
  assert.equal(await action(found,'terima'),303);
  assert.equal(await action(lost,'verifikasi',{pasangan:found}),303);
  assert.equal((await getJson('/api/petugas/laporan/'+lost)).verification.pairId,found);
  assert.equal((await getJson('/api/laporan/'+found)).report.status,'Dalam Verifikasi');
  for (let i=0;i<2;i++) assert.equal(await action(lost,'serahkan',{pasangan:found,konfirmasi:'ya'}),303);
  for (const id of [lost,found]) {
    assert.equal((await getJson('/api/laporan/'+id)).report.status,'Dikembalikan');
  }
  await checkData('selesai',lost,found);
  await request('/petugas/keluar',{method:'POST'});
  assert.equal((await request('/petugas/'+found+'/foto')).response.status,403);
  return {lost,found};
}

async function main() {
  const {MongoClient} = require('mongodb');
  const {createClient} = require('redis');
  const neo4j = require('neo4j-driver');
  const mongo = new MongoClient(process.env.MONGO_URL);
  const redis = createClient({url:process.env.REDIS_URL});
  redis.on('error',e=>console.error(e.message));
  const graph = neo4j.driver(process.env.NEO4J_URI,neo4j.auth.basic('neo4j',process.env.NEO4J_PASSWORD));
  try {
    await mongo.connect();
    await redis.connect();
    const collection = mongo.db('lost_found').collection('laporan');
    await runDemo('http://127.0.0.1:8000',process.env.STAFF_USER,process.env.STAFF_PASSWORD,
      async (phase,lost,found) => {
        if (phase==='awal') {
          assert.equal(await collection.countDocuments({_id:lost}),1);
          const status = await redis.get('status:'+lost);
          assert.equal(status,'Aktif');
          console.log('TC-01 | Redis | status:'+lost+' = '+status);
        }
        if (phase==='cocok') {
          const edges = await graph.executeQuery(
            'MATCH (:Laporan {id:$lost})-[r:BERPOTENSI_COCOK]->(:Laporan {id:$found}) RETURN count(r) AS total',
            {lost,found},{database:'neo4j'});
          assert.equal(edges.records[0].get('total').toNumber(),1);
          console.log('Neo4j |',lost,'-[:BERPOTENSI_COCOK]->',found,'| 1 relasi');
          for(const [id,expected] of [[lost,'shardA'],[found,'shardB']]) {
            const doc = await collection.findOne({_id:id});
            const result = await collection.find({_id:id,'lokasi.kecamatan':doc.lokasi.kecamatan,
              waktu_kejadian:doc.waktu_kejadian}).explain('executionStats');
            const shards = result.executionStats.executionStages.shards;
            const hits = shards.filter(s => (s.nReturned ?? s.executionStages?.nReturned) > 0);
            assert.deepEqual(hits.map(s=>s.shardName),[expected]);
            console.log(id,'→',expected);
          }
        }
        if (phase==='selesai') {
          const final = await redis.mGet(['status:'+lost,'status:'+found]);
          assert.deepEqual(final,['Dikembalikan','Dikembalikan']);
          console.log('TC-02 | Redis |',lost,'=',final[0],'|',found,'=',final[1]);
        }
      });
    console.log('Semua pemeriksaan demo berhasil.');
  } finally { await Promise.allSettled([mongo.close(),redis.isOpen && redis.quit(),graph.close()]); }
}
if (require.main === module) main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports = {runDemo};
