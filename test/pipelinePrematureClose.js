const t = require('tap');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream/promises');
const unzip = require('../');

const standardArchive = path.join(__dirname, '../testData/compressed-standard/archive.zip');
const commentArchive = path.join(__dirname, '../testData/compressed-comment/archive.zip');

// Fail instead of hanging forever when the parser never finishes.
function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise(function(resolve, reject) {
      timer = setTimeout(function() { reject(new Error('timed out after ' + ms + 'ms')); }, ms);
    })
  ]).finally(function() { clearTimeout(timer); });
}

function drainPipeline(archive, readOpts) {
  return pipeline(
    fs.createReadStream(archive, readOpts),
    unzip.Parse({ skipInflate: true, forceStream: true }),
    async source => {
      for await (const entry of source) {
        entry.autodrain();
      }
    }
  );
}

// archive.zip followed by bytes that are not part of the zip (as some tools
// append signatures or padding after the end of central directory record).
function trailingDataArchive(t) {
  const dir = t.testdir();
  const file = path.join(dir, 'trailing.zip');
  const trailer = Buffer.alloc(5000);
  for (let i = 0; i < trailer.length; i++) trailer[i] = (i * 31 + 7) & 0xff;
  fs.writeFileSync(file, Buffer.concat([fs.readFileSync(standardArchive), trailer]));
  return file;
}

t.test('pipeline with Parse completes without premature close', async t => {
  await withTimeout(drainPipeline(standardArchive), 5000);
  t.pass('pipeline completed');
});

t.test('pipeline with Parse completes for a zip with a comment', async t => {
  await withTimeout(drainPipeline(commentArchive), 5000);
  t.pass('pipeline completed');
});

t.test('pipeline with Parse completes for a zip followed by trailing data', async t => {
  await withTimeout(drainPipeline(trailingDataArchive(t)), 5000);
  t.pass('pipeline completed');
});

t.test('Extract().promise() resolves for a zip followed by trailing data', async t => {
  const archive = trailingDataArchive(t);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'unzipper-trailing-'));
  t.teardown(function() { fs.rmSync(target, { recursive: true, force: true }); });
  await withTimeout(
    fs.createReadStream(archive).pipe(unzip.Extract({ path: target })).promise(),
    5000
  );
  t.ok(fs.existsSync(path.join(target, 'file.txt')), 'extracted file.txt');
});

// Small reads make the trailing bytes arrive as writes after the end of
// central directory record has been parsed.
t.test('pipeline with Parse completes when trailing data arrives in later chunks', async t => {
  await withTimeout(drainPipeline(trailingDataArchive(t), { highWaterMark: 1024 }), 5000);
  t.pass('pipeline completed');
});

t.test('Extract().promise() resolves when trailing data arrives in later chunks', async t => {
  const archive = trailingDataArchive(t);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'unzipper-trailing-'));
  t.teardown(function() { fs.rmSync(target, { recursive: true, force: true }); });
  await withTimeout(
    fs.createReadStream(archive, { highWaterMark: 1024 }).pipe(unzip.Extract({ path: target })).promise(),
    5000
  );
  t.ok(fs.existsSync(path.join(target, 'file.txt')), 'extracted file.txt');
});
