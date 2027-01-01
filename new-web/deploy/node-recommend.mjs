import { Readable } from 'node:stream';
import { handleRecommendation } from '../simulator/recommend-api.mjs';

export async function recommendNode(req, res, url, catalog, rankModel) {
  const body = req.method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {};
  const request = new Request(url, { method: req.method, headers: req.headers, ...body });
  const response = await handleRecommendation(request, catalog, rankModel);
  if (!res.destroyed) {
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  }
}
