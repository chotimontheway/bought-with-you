// Vercel Function entry: every path that is not a static file is rewritten here (vercel.json) and answered by
// the same request handler the local server uses. State that must be the same on every instance (CoinGecko
// usage, the rate limits that guard it, results, running analyses) goes through src/shared.mjs.
import { handleRequest } from '../src/server.mjs';

export default function handler(req, res) {
  return handleRequest(req, res);
}
