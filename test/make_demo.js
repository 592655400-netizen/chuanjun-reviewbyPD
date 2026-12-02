const fs = require('fs');

function varint(n) {
  const out = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Buffer.from(out);
}

const map = Buffer.from('dota', 'utf8');
const msg = Buffer.concat([
  Buffer.from([0x2a, map.length]), map,
  Buffer.from([0x68]), varint(1234),
  Buffer.from([0x78]), varint(1796000000),
]);
const magic = Buffer.from('PBDEMS2\0', 'latin1');
const demo = Buffer.concat([magic, varint(msg.length), msg, Buffer.alloc(2048, 7)]);
fs.writeFileSync('D:/王大神的代码工作区/relic-review/test/9111965774.dem', demo);
console.log('wrote', demo.length);

(async () => {
  const r = await fetch('http://127.0.0.1:3010/api/replay', {
    method: 'POST',
    headers: { 'x-filename': encodeURIComponent('9111965774.dem'), 'content-type': 'application/octet-stream' },
    body: demo,
  });
  console.log(r.status, await r.text());
})().catch((e) => console.log('ERR', e.message));
