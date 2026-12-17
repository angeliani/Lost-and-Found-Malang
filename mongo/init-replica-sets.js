async function waitFor(description, check) {
  const deadline = Date.now() + 180_000;
  let lastError;
  do {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error.message;
    }
    await sleep(1000);
  } while (Date.now() < deadline);
  throw new Error(`${description} belum siap.${lastError ? ` ${lastError}` : ''}`);
}

async function initializeReplicaSets() {
  const replicaSets = [
    { name: 'configRS', configServer: true, hosts: ['mongo-config'] },
    { name: 'shardA', hosts: ['mongo-shard-a1', 'mongo-shard-a2', 'mongo-shard-a3'] },
    { name: 'shardB', hosts: ['mongo-shard-b1', 'mongo-shard-b2', 'mongo-shard-b3'] },
  ];

  for (const { name, configServer, hosts } of replicaSets) {
    const members = hosts.map((host, index) => ({ _id: index, host: `${host}:27017` }));
    const connections = [];
    for (const host of hosts) {
      const admin = await waitFor(`Koneksi ke ${host}`, async () => {
        const connection = await connect(
          `mongodb://${host}:27017/admin?directConnection=true&serverSelectionTimeoutMS=2000`
        );
        await connection.runCommand({ ping: 1 });
        return connection;
      });
      connections.push(admin);
    }

    const seed = connections[0];
    let needsInit = false;
    try {
      const status = await seed.runCommand({ replSetGetStatus: 1 });
      if (status.set !== name) throw new Error(`Diharapkan replica set ${name}, ditemukan ${status.set}.`);
    } catch (error) {
      if (error.code !== 94 && error.codeName !== 'NotYetInitialized') throw error;
      needsInit = true;
    }

    if (needsInit) {
      const config = { _id: name, members };
      if (configServer) config.configsvr = true;
      await seed.runCommand({ replSetInitiate: config });
    }

    await waitFor(`Replica set ${name}`, async () => {
      const states = [];
      for (const admin of connections) states.push(await admin.runCommand({ hello: 1 }));
      const primaries = states.filter((state) => state.setName === name && state.isWritablePrimary);
      const secondaries = states.filter((state) => state.setName === name && state.secondary);
      return primaries.length === 1 && secondaries.length === hosts.length - 1;
    });
    print(`${name} siap: 1 primary, ${hosts.length - 1} secondary.`);
  }
}

initializeReplicaSets();
