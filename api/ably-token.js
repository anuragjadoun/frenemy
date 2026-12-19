import crypto from 'node:crypto';
import Ably from 'ably';

function sanitizeClientId(raw) {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') {
    return `frenemy-${crypto.randomUUID()}`;
  }
  const cleaned = value.trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 64);
  return cleaned.length > 0 ? cleaned : `frenemy-${crypto.randomUUID()}`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const apiKey = (process.env.ABLY_API_KEY ?? '').trim();
  if (!apiKey) {
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }
    res.status(200).json({ configured: false });
    return;
  }

  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }

  try {
    const clientId = sanitizeClientId(req.query?.clientId);
    const rest = new Ably.Rest({ key: apiKey });
    const tokenRequest = await rest.auth.createTokenRequest({
      clientId,
      capability: {
        'frenemy:*': ['publish', 'subscribe', 'presence'],
      },
      ttl: 1000 * 60 * 60,
    });
    res.status(200).json(tokenRequest);
  } catch {
    res.status(200).json({ configured: false });
  }
}
