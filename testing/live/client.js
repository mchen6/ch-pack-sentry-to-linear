'use strict';
// The driver's own MCP client, for its reads (and E11's refused calls): the runtime's SDK copy, the key read from the
// file named and sent as "<scheme> <key>" in Authorization, never printed. Each call answers
// {isError, json: [its text blocks that parse as JSON], structured: its structuredContent or null}.
//   const c = await openClient({url, scheme, keyFile});  await c.call(tool, args);  await c.close();
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..', '..');
const RUNTIME = path.dirname(require.resolve('countinghouse/package.json', {paths: [REPO]}));
const SDK = path.dirname(path.dirname(require.resolve('@modelcontextprotocol/sdk/client/index.js', {paths: [RUNTIME]})));
const {Client} = require(path.join(SDK, 'client', 'index.js'));
const {StreamableHTTPClientTransport} = require(path.join(SDK, 'client', 'streamableHttp.js'));

function keyFrom(file) {
  let key = '';
  try { key = fs.readFileSync(file, 'utf8').trim(); } catch (e) { throw new Error(`the key file can't be read (${e.code || e.name})`); }
  if (key === '') throw new Error('the key file is empty');
  return key;
}

function answerOf(r) {
  const json = [];
  for (const b of (r != null && Array.isArray(r.content) ? r.content : [])) {
    if (b == null || b.type !== 'text' || typeof b.text !== 'string') continue;
    try { json.push(JSON.parse(b.text)); } catch { /* not JSON */ }
  }
  const structured = r != null && r.structuredContent != null && typeof r.structuredContent === 'object' ? r.structuredContent : null;
  return {isError: r != null && r.isError === true, json, structured};
}

async function openClient({url, scheme, keyFile}) {
  const key = keyFrom(keyFile);
  const client = new Client({name: 'ch-pack-sentry-to-linear-live', version: '0'});
  const transport = new StreamableHTTPClientTransport(new URL(url), {requestInit: {headers: {Authorization: `${scheme} ${key}`}}});
  await client.connect(transport);
  return {
    call: async (name, args) => answerOf(await client.callTool({name, arguments: args})),
    close: () => client.close().catch(() => {}),
  };
}

module.exports = {openClient};
