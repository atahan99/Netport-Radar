// Smoke test for a running container. It runs inside the container, where the
// ws package is installed:
//   docker exec -i -w /app <name> node --input-type=module - < docker/smoke.mjs
// Passes once `init` has arrived and a feed message carries the host name example.com, so
// make a request to https://example.com from the host while it waits.
import WebSocket from 'ws';

const fail = (msg) => {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
};
setTimeout(() => fail('no example.com flight within 40 s'), 40_000);

const ws = new WebSocket('ws://127.0.0.1:8090');
ws.on('error', (e) => fail(String(e)));
let init = false;
ws.on('message', (data) => {
  // An exact host name match anywhere in the message, not a substring of the text.
  let seen = false;
  const msg = JSON.parse(String(data), (_k, v) => {
    if (v === 'example.com') seen = true;
    return v;
  });
  if (msg.type === 'init') {
    init = true;
    console.log('init received');
    if (msg.backend.capture !== 'tshark') fail('expected the tshark backend');
  }
  if (init && seen) {
    console.log('flight seen');
    process.exit(0);
  }
});
