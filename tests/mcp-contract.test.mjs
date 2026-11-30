import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcp } from '../src/mcp.mjs';

test('MCP timing exports homogeneous fixed-length arrays and validates before forwarding', async t => {
  const calls = [];
  const server = createMcp({ call: async (method, args) => { calls.push({ method, args }); return { ok: true }; } });
  const client = new Client({ name: 'timing-contract', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st); await client.connect(ct);
  t.after(async () => { await client.close(); await server.close(); });
  const tools = (await client.listTools()).tools;
  const properties = name => tools.find(tool => tool.name === `browser_${name}`).inputSchema.properties;
  const batchStep = action => properties('batch').steps.items.oneOf.find(branch => branch.properties.action.const === action).properties;
  const cases = [
    ['click', { selector: '#go' }, 'settle_ms', properties('click').settle_ms],
    ['drag', { source: { selector: '#from' }, destination: { x: 20, y: 30 } }, 'settle_ms', properties('drag').settle_ms],
    ['type', { selector: '#edit', text: 'abc' }, 'delay_ms', properties('type').delay_ms],
    ['click', { selector: '#go' }, 'settle_ms', batchStep('click').settle_ms, true],
    ['type', { selector: '#edit', text: 'abc' }, 'delay_ms', batchStep('type').delay_ms, true],
  ];
  for (const [action, args, field, schema, batch] of cases) {
    const context = `${batch ? 'batch ' : ''}${action}.${field}`;
    const array = schema.anyOf.find(branch => branch.type === 'array');
    assert.deepEqual(array, { type: 'array', items: { type: 'integer', minimum: 0, maximum: 1000 }, minItems: 2, maxItems: 2 }, context);
    const call = value => client.callTool({ name: `browser_${batch ? 'batch' : action}`, arguments: {
      tab_handle: 'test', ...(batch ? { steps: [{ action, ...args, [field]: value }] } : { ...args, [field]: value }),
    } });
    for (const value of [0, 1000, [0, 1000], [1000, 1000]]) {
      const before = calls.length;
      assert.ok(!(await call(value)).isError, context);
      assert.equal(calls.length, before + 1, context);
      const forwarded = batch ? calls.at(-1).args.steps[0] : calls.at(-1).args;
      assert.deepEqual(forwarded[field], value, context);
    }
    for (const value of [-1, 1001, 0.5, [], [0], [0, 1, 2], [-1, 0], [0, 1001], [1, 0], [0, 0.5], [0, '1']]) {
      const before = calls.length;
      assert.equal((await call(value)).isError, true, `${context}: ${JSON.stringify(value)}`);
      assert.equal(calls.length, before, context);
    }
  }
});

test('MCP rejects unknown fields before forwarding and wait step schema matches runtime', async t => {
  const calls = [];
  const server = createMcp({ call: async (method, args) => {
    calls.push({ method, args });
    return method === 'screenshot' ? { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', capture: {} } : { ok: true };
  } });
  const client = new Client({ name: 'contract', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st); await client.connect(ct);
  t.after(async () => { await client.close(); await server.close(); });
  const tools = (await client.listTools()).tools;
  for (const tool of tools) assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
  const waitStep = tools.find(tool => tool.name === 'browser_batch').inputSchema.properties.steps.items.oneOf.find(branch => branch.properties.action.const === 'wait');
  assert.equal(waitStep.properties.wait_for, undefined);
  for (const [name, args, path] of [
    ['click', { x: 20, y: 30, observation: {} }, 'observation'],
    ['click', { x: 20, y: 30, expected_target: { selector: '#go', typo: true } }, 'typo'],
    ['wait', { condition: 'url', expected: '/', wait_for: {} }, 'wait_for'],
    ['click', { selector: '#go', wait_for: { checks: [{ condition: 'url', expected: '/', timeout_ms: 100 }] } }, 'timeout_ms'],
    ['batch', { steps: [{ action: 'wait', condition: 'url', expected: '/', wait_for: { checks: [{ condition: 'url', expected: '/' }] } }] }, 'wait_for'],
  ]) {
    const result = await client.callTool({ name: `browser_${name}`, arguments: { tab_handle: 'test', ...args } });
    assert.equal(result.isError, true); assert.match(result.content[0].text, new RegExp(path));
    assert.equal(calls.length, 0);
  }
  const call = (name, args) => client.callTool({ name: `browser_${name}`, arguments: { tab_handle: 'test', ...args } });
  for (const name of ['click', 'read_text', 'wait', 'read_control', 'screenshot']) {
    assert.ok(!(await call(name, { selector: '¥45', selector_type: 'text', scope: '#plans', text_match: 'contains', ...(name === 'wait' ? { condition: 'visible' } : {}) })).isError);
    assert.equal(calls.at(-1).args.scope, '#plans');
  }
  assert.ok(!(await call('click', { x: 25, y: 35, coordinate_space: 'image', screenshot_id: 'capture', expected_target: { selector: '¥45', selector_type: 'text', scope: '#plans' } })).isError);
  assert.equal(calls.at(-1).args.expected_target.scope, '#plans');
  for (const args of [{ selector: '#go', text_match: 'exact' }, { x: 20, y: 30, coordinate_space: 'image' }, { selector: '#go', expected_target: { selector: '#go' } }]) {
    const before = calls.length;
    assert.equal((await call('click', args)).isError, true); assert.equal(calls.length, before);
  }
  assert.ok(!(await call('read_control', { ref: 'blocker', view: 'context', max_nodes: 10 })).isError);
  assert.equal(calls.at(-1).args.max_options, undefined);
  for (const args of [{ selector:'#overlay',view:'context',max_options:3 }, { selector:'#overlay',view:'context',popup_selector:'#portal' }, { selector:'#overlay',max_nodes:3 }]) {
    const before=calls.length;
    assert.equal((await call('read_control',args)).isError,true);assert.equal(calls.length,before);
  }
});
