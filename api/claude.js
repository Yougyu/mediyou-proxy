import { checkRateLimit, getClientIp } from './_rate-limit.js';

// The app ships MEDIYOU_API_SECRET inside the bundle (EXPO_PUBLIC_API_SECRET),
// so anyone can extract it. This endpoint must therefore never act as an open
// relay to Anthropic: it is off unless AI_PROXY_ENABLED=true, and when on it
// only forwards a fixed shape (allowed models, capped max_tokens).
const ALLOWED_MODELS = new Set(['claude-sonnet-4-6', 'claude-haiku-4-5-20251001']);
const MAX_TOKENS_CAP = 4096;
const ALLOWED_BETAS = new Set(['pdfs-2024-09-25']);

function sanitizeBody(body) {
  if (!body || typeof body !== 'object') return { error: 'Invalid body' };
  const { model, max_tokens, messages, system } = body;
  if (!ALLOWED_MODELS.has(model)) return { error: 'Model not allowed' };
  if (!Number.isInteger(max_tokens) || max_tokens < 1 || max_tokens > MAX_TOKENS_CAP) {
    return { error: 'max_tokens out of range' };
  }
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 20) {
    return { error: 'Invalid messages' };
  }
  if (system !== undefined && typeof system !== 'string') return { error: 'Invalid system' };
  // Drop everything else (tools, stream, metadata, ...).
  return { value: { model, max_tokens, messages, ...(system ? { system } : {}) } };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (process.env.AI_PROXY_ENABLED !== 'true') {
    return res.status(503).json({ error: 'AI proxy disabled' });
  }

  const ip = getClientIp(req);
  const rate = checkRateLimit(ip);
  res.setHeader('X-RateLimit-Limit', '20');
  res.setHeader('X-RateLimit-Remaining', String(rate.remaining));
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(Math.ceil((rate.resetAt - Date.now()) / 1000)));
    return res.status(429).json({ error: 'Too many requests' });
  }

  const secret = req.headers['x-mediyou-secret'];
  if (!secret || secret !== process.env.MEDIYOU_API_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const parsed = sanitizeBody(req.body);
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  const beta = req.headers['anthropic-beta'];
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': process.env.ANTHROPIC_API_KEY,
    'anthropic-version': '2023-06-01',
    ...(typeof beta === 'string' && ALLOWED_BETAS.has(beta) ? { 'anthropic-beta': beta } : {}),
  };

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers,
      body: JSON.stringify(parsed.value),
    });
    const data = await response.json();
    return res.status(response.status).json(data);
  } catch (error) {
    return res.status(500).json({ error: 'Proxy error' });
  }
}
