
const { openStore, delay } = require('./store');
const { createApp } = require('./app');

async function start() {
  let store;

  while (!store) {
    try {
      store = await openStore();
    } catch (e) {
      console.error('Menunggu MongoDB:', e.message);
      await delay(3000);
    }
  }

  const app = createApp(store, {
    user: process.env.STAFF_USER,
    password: process.env.STAFF_PASSWORD,
    uploadDir: process.env.PHOTO_DIR || '/data/photos'
  });

  const server = app.listen(
      8000,
      '0.0.0.0',
      () => console.log('Temu Malang berjalan pada port 8000.')
  );

  const stop = () => server.close(async () => {
    await store.close();
    process.exit(0);
  });

  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

start().catch(e => {
  console.error(e.message);
  process.exit(1);
});
