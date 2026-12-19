const DEFAULT_STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

const VALID_ICE_SCHEME_RE = /^(?:turns?|stuns?):/i;

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const iceServers = [...DEFAULT_STUN_SERVERS];

  const rawTurnUrls = (process.env.TURN_URLS ?? '').trim();
  const turnUsername = (process.env.TURN_USERNAME ?? '').trim();
  const turnCredential = process.env.TURN_CREDENTIAL ?? '';

  if (rawTurnUrls.length > 0 && turnUsername.length > 0 && turnCredential.length > 0) {
    const turnUrls = rawTurnUrls
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && VALID_ICE_SCHEME_RE.test(entry));

    if (turnUrls.length > 0) {
      iceServers.push({
        urls: turnUrls,
        username: turnUsername,
        credential: turnCredential,
      });
    }
  }

  if (req.method === 'HEAD') {
    res.status(200).end();
    return;
  }

  res.status(200).json({ iceServers });
}
