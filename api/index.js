const { openStore } = require('../web/store');
const { createApp } = require('../web/app');

let appPromise;

function getApp() {
  if (!appPromise) {
    appPromise = openStore()
      .then((store) =>
        createApp(store, {
          user: process.env.STAFF_USER,
          password: process.env.STAFF_PASSWORD,
          uploadDir: '/tmp/photos',
        })
      )
      .catch((err) => {
        appPromise = null;
        throw err;
      });
  }
  return appPromise;
}

module.exports = async (req, res) => {
  const app = await getApp();
  return app(req, res);
};
