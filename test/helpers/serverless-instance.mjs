// One "function instance" for the serverless tests: the Vercel entry (api/index.mjs) behind a plain node:http
// server on PORT. Several of these share one folder as their store (BWY_SHARED_DIR), like instances share the
// Blob store on Vercel, while each keeps its own memory and data folder.
import http from 'node:http';
import handler from '../../api/index.mjs';

const port = +process.env.PORT;
http.createServer(handler).listen(port, '127.0.0.1');
