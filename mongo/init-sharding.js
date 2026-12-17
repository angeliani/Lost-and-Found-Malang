async function initializeSharding() {
  const admin = db.getSiblingDB('admin');
  const reportsDb = db.getSiblingDB('lost_found');
  const collectionName = 'laporan';
  const namespace = `${reportsDb.getName()}.${collectionName}`;
  const shardKey = { 'lokasi.kecamatan': 1, waktu_kejadian: 1 };
  const shards = {
    shardA: 'shardA/mongo-shard-a1:27017,mongo-shard-a2:27017,mongo-shard-a3:27017',
    shardB: 'shardB/mongo-shard-b1:27017,mongo-shard-b2:27017,mongo-shard-b3:27017',
  };

  const { shards: registeredShards } = await admin.runCommand({ listShards: 1 });
  for (const [name, connection] of Object.entries(shards)) {
    if (!registeredShards.some((shard) => shard._id === name)) {
      await admin.runCommand({ addShard: connection, name });
    }
  }

  const metadata = db.getSiblingDB('config');
  const current = await metadata.collections.findOne({ _id: namespace, unsplittable: { $ne: true } });
  if (current) {
    if (JSON.stringify(current.key) !== JSON.stringify(shardKey)) {
      throw new Error(`Shard key berbeda pada ${namespace}.`);
    }
    print(`${namespace} sudah di-shard.`);
  } else {
    const existing = await reportsDb.getCollectionInfos({ name: collectionName });
    if (existing.length === 0) {
      await reportsDb.createCollection(collectionName, {
        validator: {
          $jsonSchema: {
            bsonType: 'object',
            required: ['lokasi', 'waktu_kejadian'],
            properties: {
              lokasi: {
                bsonType: 'object',
                required: ['kecamatan'],
                properties: { kecamatan: { bsonType: 'string', minLength: 1 } },
              },
              waktu_kejadian: { bsonType: 'date' },
            },
          },
        },
      });
    }

    await reportsDb.getCollection(collectionName).createIndex(shardKey);

    // Batas demo menunjukkan bahwa laporan satu kecamatan bisa terbagi menurut waktu.
    const minKey = EJSON.deserialize({ $minKey: 1 });
    const maxKey = EJSON.deserialize({ $maxKey: 1 });
    const lowerBound = { 'lokasi.kecamatan': minKey, waktu_kejadian: minKey };
    const splitPoint = {
      'lokasi.kecamatan': 'Lowokwaru',
      waktu_kejadian: ISODate('2026-10-31T17:00:00Z'), // 1 November 2026, 00.00 WIB
    };
    const upperBound = { 'lokasi.kecamatan': maxKey, waktu_kejadian: maxKey };

    await admin.runCommand({ addShardToZone: 'shardA', zone: 'rentang_a' });
    await admin.runCommand({ addShardToZone: 'shardB', zone: 'rentang_b' });
    await admin.runCommand({
      updateZoneKeyRange: namespace, min: lowerBound, max: splitPoint, zone: 'rentang_a',
    });
    await admin.runCommand({
      updateZoneKeyRange: namespace, min: splitPoint, max: upperBound, zone: 'rentang_b',
    });
    await admin.runCommand({ shardCollection: namespace, key: shardKey });
    print(`${namespace} siap digunakan melalui mongo-router.`);
  }
}

initializeSharding();
