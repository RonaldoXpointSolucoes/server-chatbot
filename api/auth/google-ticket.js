/**
 * POST /api/auth/google-ticket
 * Verifies a short-lived HMAC-SHA256 `verifiedTicket` (`xpgt_v1.<payload>.<sig>`)
 * using `crypto.timingSafeEqual` + expiration check, returning the server-verified Google identity.
 */

import {
  resolveOAuthSigningSecret,
  verifyGoogleTicket
} from '../../src/utils/googleOAuthServerCore.mjs';

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ valid: false, error: 'Method Not Allowed' }));
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ valid: false, error: 'Corpo JSON inválido.' }));
  }

  const ticket = typeof body?.ticket === 'string' ? body.ticket.trim() : '';
  const secret = resolveOAuthSigningSecret(process.env);
  const verification = verifyGoogleTicket(ticket, secret);

  if (!verification.valid || !verification.identity) {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(
      JSON.stringify({
        valid: false,
        error: verification.error || 'Ticket Google OAuth inválido ou expirado.'
      })
    );
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.end(
    JSON.stringify({
      valid: true,
      identity: verification.identity
    })
  );
}
