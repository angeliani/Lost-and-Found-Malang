// api/index.js
const { createApp } = require('../web/app');
// Import koneksi store (MongoDB, Redis, Neo4j) dan config dari file server.js / index.js lokalmu

let appPromise;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      // 1. Inisialisasi store (MongoDB, Redis, Neo4j) & config seperti di file server lokalmu
      const store = await initStore(); 
      const config = {
        uploadDir: '/tmp/uploads', // Wajib pakai /tmp di Vercel karena filesystem bersifat read-only
        user: process.env.STAFF_USER,
        password: process.env.STAFF_PASSWORD
      };
      return createApp(store, config);
    })();
  }
  return appPromise;
}

module.exports = async (req, res) => {
  const app = await getApp();
  return app(req, res);
};
