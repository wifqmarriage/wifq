// Vercel starts here; vercel.json sends every address to this file. The app itself is ../server.mjs.
let handler;
try { ({ default: handler } = await import('../server.mjs')); }
catch (e) {
  console.error(e.message); // the setting that is missing: see Logs in Vercel
  handler = (_req, res) => { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end('Wifq is not set up yet. Open this project in Vercel, then Logs, to see which setting is missing.'); };
}
export default handler;
