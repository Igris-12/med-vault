import 'dotenv/config';
import { MongoClient } from 'mongodb';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import release from './release.json' with { type: 'json' };
import { appFor } from './labs/api.js';
import { LabStore } from './labs/store.js';

async function start() {
  const client = await MongoClient.connect(
    process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/medvault',
  );
  const store = new LabStore(client.db());
  await store.init();
  if (process.argv[2] === 'worker') {
    process.on('disconnect', () => process.exit());
    while (true) {
      try {
        if (!(await store.runOne())) await sleep(750);
      } catch {
        console.error('Lab worker unavailable');
        await sleep(3000);
      }
    }
  }
  const app = appFor(store, async (token) => {
    const { default: admin } = await import('./config/firebase.js');
    return (await admin.auth().verifyIdToken(token)).uid;
  });
  const port = Number(process.env.PORT || 3001);
  app.listen(port, () => {
    console.log('Lab API listening on port ' + port);
    function supervise() {
      const worker = fork(fileURLToPath(import.meta.url), ['worker']);
      worker.once('exit', () => setTimeout(supervise, 2000));
    }
    if (release.workers.includes('lab-extraction')) supervise();
  });
}
start().catch(() => {
  console.error('Lab startup failed. Check MongoDB and configuration.');
  process.exit(1);
});
