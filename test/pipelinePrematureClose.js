const t = require('tap');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');
const { Writable } = require('stream');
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

t.test('a backpressured destination sees every entry before the parser ends', async t => {
  const parser = unzip.Parse({ forceStream: true });
  const inputFinished = once(parser, 'finish');
  const paths = [];
  const destination = new Writable({
    objectMode: true,
    highWaterMark: 1,
    write(entry, encoding, callback) {
      paths.push(entry.path);
      entry.autodrain();
      if (paths.length === 1) {
        // Hold back subsequent entries until the parser has received the entire ZIP.
        inputFinished.then(() => setImmediate(callback), callback);
      } else {
        callback();
      }
    }
  });

  await withTimeout(pipeline(fs.createReadStream(trailingDataArchive(t)), parser, destination), 5000);
  t.same(paths, ['dir/', 'dir/fileInsideDir.txt', 'file.txt', 'emptydir/', 'emptyroot/', 'emptyroot/emptydir/']);
});

t.test('destroying Parse emits close', async t => {
  const parser = unzip.Parse();
  const closed = once(parser, 'close');
  parser.destroy();
  await withTimeout(closed, 1000);
  t.ok(parser.closed);
});

t.test('an entry-event-only parser emits one end and one close', async t => {
  const parser = unzip.Parse();
  const events = [];
  parser.on('entry', entry => entry.autodrain());
  parser.on('end', () => events.push(['end', parser.readableEnded]));
  parser.on('close', () => events.push(['close', parser.closed]));
  const closed = once(parser, 'close');

  await withTimeout(Promise.all([pipeline(fs.createReadStream(standardArchive), parser), closed]), 5000);
  t.same(events, [['end', true], ['close', true]]);
});
