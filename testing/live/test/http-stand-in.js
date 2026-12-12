'use strict';
// A local MCP server over HTTP for the live driver's own tests: stateless, one transport per request. Each call is
// logged with its tool, its arguments and the request's Authorization header; route(tool, args) answers it.
const http = require('node:http');
const path = require('node:path');

const RUNTIME = path.dirname(require.resolve('countinghouse/package.json'));
const SDK = path.dirname(path.dirname(require.resolve('@modelcontextprotocol/sdk/client/index.js', {paths: [RUNTIME]})));
const {Server} = require(path.join(SDK, 'server', 'index.js'));
const {StreamableHTTPServerTransport} = require(path.join(SDK, 'server', 'streamableHttp.js'));
const {ListToolsRequestSchema, CallToolRequestSchema} = require(path.join(SDK, 'types.js'));

function standIn(name, tools) {
  const s = {name, calls: [], errors: [], route: (tool) => { throw new Error(`no ${tool} call is expected`); }};
  s.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      let message;
      try { message = body !== '' ? JSON.parse(body) : undefined; } catch { res.writeHead(400); return res.end(); }
      try {
        const mcp = new Server({name: `${name}-stand-in`, version: '0'}, {capabilities: {tools: {}}});
        mcp.setRequestHandler(ListToolsRequestSchema, async () => ({tools: tools.map((t) => ({name: t, inputSchema: {type: 'object'}}))}));
        mcp.setRequestHandler(CallToolRequestSchema, async (r) => {
          s.calls.push({tool: r.params.name, args: r.params.arguments, authorization: req.headers.authorization});
          try {
            return await s.route(r.params.name, r.params.arguments || {});
          } catch (e) {
            s.errors.push(String(e && e.message));
            throw e;
          }
        });
        const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
        res.on('close', () => { transport.close(); mcp.close(); });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, message);
      } catch (e) {
        s.errors.push(String(e && e.stack));
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
  });
  return new Promise((resolve, reject) => {
    s.server.once('error', reject);
    s.server.listen(0, '127.0.0.1', () => { s.url = `http://127.0.0.1:${s.server.address().port}`; resolve(s); });
  });
}

const closeStandIn = (s) => new Promise((resolve) => { if (s == null) return resolve(); s.server.closeAllConnections(); s.server.close(() => resolve()); });

module.exports = {standIn, closeStandIn};
