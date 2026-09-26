require('dotenv').config();
const app = require('./src/app');
const { startBroadcastLoop } = require('./src/services/broadcast.service');

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
  startBroadcastLoop();
});
