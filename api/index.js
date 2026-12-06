// language: JavaScript (Node 20+), file: api/index.js
// Vercel entry point: the whole Express app runs as one serverless function.
'use strict';

let app = null;
let bootError = null;

try {
  app = require('../server.js');
} catch (err) {
  bootError = err;
  console.error('BOOT FAILED:', err);
}

module.exports = (req, res) => {
  if (bootError) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(`BOOT ERROR\n${bootError && (bootError.stack || bootError.message)}`);
    return undefined;
  }
  return app(req, res);
};
