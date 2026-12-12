'use strict';
// The driver's own MCP client for its reads: the key read from a file and sent in the header the remote takes; each
// answer as {isError, json, structured}.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openClient} = require('../client');
const {standIn, closeStandIn} = require('./http-stand-in');

const tokenOf = (name) => ['fake', name, 'token', 'Q'.repeat(24)].join('-');

test('a read sends the key from its file under the remote\'s scheme and answers its blocks parsed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-p2-live-'));
  const s = await standIn('linear', ['get_team']);
  let c = null;
  try {
    fs.writeFileSync(path.join(dir, 'key'), `${tokenOf('linear')}\n`, {mode: 0o600});
    s.route = async () => ({content: [{type: 'text', text: JSON.stringify({id: 'T', key: 'K'})}, {type: 'text', text: 'not json'}], structuredContent: {a: 1}});
    c = await openClient({url: `${s.url}/mcp`, scheme: 'Bearer', keyFile: path.join(dir, 'key')});
    const a = await c.call('get_team', {query: 'K'});
    assert.deepStrictEqual(a, {isError: false, json: [{id: 'T', key: 'K'}], structured: {a: 1}});
    assert.strictEqual(s.calls[0].authorization, `Bearer ${tokenOf('linear')}`);
  } finally {
    if (c != null) await c.close();
    await closeStandIn(s);
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('a tool error is an answer with isError, not a throw', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-p2-live-'));
  const s = await standIn('linear', ['save_comment']);
  let c = null;
  try {
    fs.writeFileSync(path.join(dir, 'key'), tokenOf('linear'), {mode: 0o600});
    s.route = async () => ({isError: true, content: [{type: 'text', text: 'refused'}]});
    c = await openClient({url: `${s.url}/mcp`, scheme: 'Bearer', keyFile: path.join(dir, 'key')});
    assert.deepStrictEqual(await c.call('save_comment', {}), {isError: true, json: [], structured: null});
  } finally {
    if (c != null) await c.close();
    await closeStandIn(s);
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('a key file that is missing or empty is refused before any call', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-p2-live-'));
  try {
    await assert.rejects(openClient({url: 'http://127.0.0.1:9/mcp', scheme: 'Bearer', keyFile: path.join(dir, 'none')}), /key file can't be read/);
    fs.writeFileSync(path.join(dir, 'empty'), '\n');
    await assert.rejects(openClient({url: 'http://127.0.0.1:9/mcp', scheme: 'Bearer', keyFile: path.join(dir, 'empty')}), /key file is empty/);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
