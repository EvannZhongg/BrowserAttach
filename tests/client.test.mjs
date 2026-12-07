import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { AttachClient } from '../src/client.mjs';

test('a dispatched operation with a lost receipt fails without reconnecting or replaying', async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const client = new AttachClient({ port: server.address().port, token: 'secret' }, 'must-not-read-pairing.json');
  t.after(async () => { await client.close(); await new Promise(resolve => server.close(resolve)); });
  let connections = 0;
  const received = [];
  server.on('connection', ws => {
    connections++;
    ws.on('message', raw => {
      const request = JSON.parse(raw);
      received.push(request.method);
      if (request.method === 'click') ws.terminate();
      else ws.send(JSON.stringify({ id: request.id, result: { browsers: [] } }));
    });
  });
  await assert.rejects(client.call('click', { tab_handle: 'old-handle' }), /outcome may be unknown/);
  assert.deepEqual(received, ['click']);
  assert.equal(connections, 1);
  assert.deepEqual(await client.call('list_browsers'), { browsers: [] });
  assert.deepEqual(received, ['click', 'list_browsers']);
  assert.equal(connections, 2);
});

test('a rejected handshake is reported without attempting Hub recovery', async t => {
  const server = http.createServer();
  server.on('upgrade', (request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new AttachClient({ port: server.address().port, token: 'wrong' }, 'must-not-read-pairing.json');
  t.after(async () => { await client.close(); await new Promise(resolve => server.close(resolve)); });
  await assert.rejects(client.call('list_browsers'), /Unexpected server response: 403/);
});

test('a client without a pairing path reports a stopped Hub without starting one', async t => {
  const server = http.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new AttachClient({ port: server.address().port, token: 'secret' });
  await new Promise(resolve => server.close(resolve));
  t.after(() => client.close());
  await assert.rejects(client.call('list_browsers'), { code: 'ECONNREFUSED' });
});
