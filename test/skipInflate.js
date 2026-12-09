const test = require('tap').test;
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Readable } = require('stream');
const unzip = require('../');

function crc32(buf) {
  let c, crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xFF;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Builds a zip whose local headers carry the sizes. method 8 entries are deflated, method 0 entries stored.
function makeZip(entries) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  entries.forEach(function(e) {
    const name = Buffer.from(e.name);
    const data = e.method === 8 ? zlib.deflateRawSync(e.content) : e.content;
    const crc = crc32(e.content);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(e.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(e.content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    parts.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
    e.raw = data;
  });
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat(parts.concat([cd, eocd]));
}

function collect(source, opts) {
  return new Promise(function(resolve, reject) {
    const out = {};
    const pending = [];
    source.pipe(unzip.Parse(opts))
      .on('error', reject)
      .on('entry', function(entry) {
        if (entry.type === 'Directory') return entry.autodrain();
        const vars = entry.vars;
        pending.push(entry.buffer().then(function(buf) {
          out[entry.path] = { buf: buf, vars: vars };
        }));
      })
      .on('close', function() {
        Promise.all(pending).then(function() { resolve(out); }, reject);
      });
  });
}

const content = Buffer.from('skipInflate test content. '.repeat(500));

test('skipInflate emits raw deflate data for deflated entries and stored data as is', function(t) {
  const entries = [
    { name: 'deflated.txt', method: 8, content: content },
    { name: 'stored.txt', method: 0, content: content }
  ];
  const zip = makeZip(entries);
  return collect(Readable.from([zip]), { skipInflate: true }).then(function(out) {
    t.equal(out['deflated.txt'].vars.compressionMethod, 8);
    t.ok(out['deflated.txt'].buf.equals(entries[0].raw), 'deflated entry is the raw compressed bytes');
    t.ok(out['deflated.txt'].buf.length < content.length, 'deflated entry is not inflated');
    t.ok(zlib.inflateRawSync(out['deflated.txt'].buf).equals(content), 'raw bytes inflate to the content');
    t.equal(out['stored.txt'].vars.compressionMethod, 0);
    t.ok(out['stored.txt'].buf.equals(content), 'stored entry is unchanged');
  });
});

test('without skipInflate deflated entries are inflated', function(t) {
  const zip = makeZip([{ name: 'deflated.txt', method: 8, content: content }]);
  return collect(Readable.from([zip])).then(function(out) {
    t.ok(out['deflated.txt'].buf.equals(content));
  });
});

test('skipInflate on a real archive: each entry is its compressed bytes and inflates to the normal output', function(t) {
  const archive = path.join(__dirname, '../testData/compressed-standard/archive.zip');
  return Promise.all([
    collect(fs.createReadStream(archive), { skipInflate: true }),
    collect(fs.createReadStream(archive))
  ]).then(function(res) {
    const raw = res[0];
    const inflated = res[1];
    t.same(Object.keys(raw).sort(), Object.keys(inflated).sort());
    t.ok(Object.keys(raw).length > 0);
    Object.keys(raw).forEach(function(name) {
      const r = raw[name];
      t.equal(r.buf.length, r.vars.compressedSize, name + ' compressed size');
      const data = r.vars.compressionMethod ? zlib.inflateRawSync(r.buf) : r.buf;
      t.ok(data.equals(inflated[name].buf), name + ' content');
    });
  });
});
