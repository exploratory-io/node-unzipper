const t = require('tap');
const fs = require('fs');
const { pipeline } = require('stream/promises');
const unzip = require('../');

t.test('pipeline with Parse completes without premature close', async t => {
  await pipeline(
    fs.createReadStream('testData/compressed-standard/archive.zip'),
    unzip.Parse({ skipInflate: true, forceStream: true }),
    async source => {
      for await (const entry of source) {
        entry.autodrain();
      }
    }
  );

  t.pass('pipeline completed');
});
