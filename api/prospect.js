const crypto = require('crypto');

// In-memory rate limit & 15-min response cache (zero-dependency; resets on cold start)
const rateStore = new Map();
const cacheStore = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.headers['x-real-ip'] || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function getSigningSecret() {
  return String(
    process.env.TOKEN_SIGNING_SECRET ||
    process.env.STRIPE_SECRET_KEY ||
    process.env.OPENROUTER_API_KEY ||
    ''
  ).trim();
}

function verifyAccessToken(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const secret = getSigningSecret();
  if (!secret) return null;
  const expected = crypto.createHmac('sha256', secret).update(parts[0]).digest('base64url');
  if (expected.length !== parts[1].length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts[1]))) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!payload || !payload.paid || (payload.exp && Date.now() > payload.exp)) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function checkRateLimit(key, limit, windowMs) {
  const now = Date.now();
  const entry = rateStore.get(key);
  if (!entry || now > entry.resetAt) {
    rateStore.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1 };
  }
  if (entry.count >= limit) {
    return { allowed: false, remaining: 0, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count += 1;
  return { allowed: true, remaining: limit - entry.count };
}

function extractJsonArray(text) {
  if (!text) return [];
  let cleaned = String(text).trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.prospects)) return parsed.prospects;
    if (parsed && Array.isArray(parsed.prospectos)) return parsed.prospectos;
  } catch (e) {}
  const firstArr = cleaned.indexOf('[');
  const lastArr = cleaned.lastIndexOf(']');
  if (firstArr !== -1 && lastArr > firstArr) {
    try {
      const parsed = JSON.parse(cleaned.slice(firstArr, lastArr + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {}
  }
  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  if (firstObj !== -1 && lastObj > firstObj) {
    try {
      const parsed = JSON.parse(cleaned.slice(firstObj, lastObj + 1));
      if (parsed && Array.isArray(parsed.prospects)) return parsed.prospects;
      if (parsed && Array.isArray(parsed.prospectos)) return parsed.prospectos;
    } catch (e) {}
  }
  return [];
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed. Use POST.' });
  }

  // Optional origin lock when APP_URL is configured
  if (process.env.APP_URL && req.headers.origin) {
    const allowedOrigin = String(process.env.APP_URL).replace(/\/$/, '');
    if (req.headers.origin !== allowedOrigin) {
      return res.status(403).json({ error: 'Origen no autorizado.' });
    }
  }

  const apiKey = String(process.env.OPENROUTER_API_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'Falta OPENROUTER_API_KEY en Vercel.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const params = body.params || {};
    const ip = getClientIp(req);
    const paidToken = verifyAccessToken(req.headers.authorization || '');
    const isPaid = Boolean(paidToken);

    // 1. Strict Rate Limiting (Free: 1 search/day per IP; Paid: configurable, default 12/hour)
    const freeDailyLimit = parseInt(process.env.FREE_DAILY_SEARCH_LIMIT || '1', 10) || 1;
    const paidHourlyLimit = parseInt(process.env.PAID_HOURLY_SEARCH_LIMIT || '12', 10) || 12;
    const rl = isPaid
      ? checkRateLimit('paid:' + ip, paidHourlyLimit, 60 * 60 * 1000)
      : checkRateLimit('free:' + ip, freeDailyLimit, 24 * 60 * 60 * 1000);

    if (!rl.allowed) {
      return res.status(429).json({
        error: isPaid
          ? 'Límite por hora alcanzado para proteger el consumo de API. Intenta de nuevo en unos minutos.'
          : 'Límite gratuito diario alcanzado (1 búsqueda/día). Recarga créditos con Stripe para continuar.'
      });
    }

    // 2. Sanitize & clamp inputs to block prompt-stuffing
    const safeName = String(params.name || '').trim().slice(0, 140);
    const safeDesc = String(params.desc || '').trim().slice(0, 450);
    const safeLoc = String(params.location || '').trim().slice(0, 80);
    const safeSector = String(params.sector || 'Cualquier sector con alto encaje').trim().slice(0, 120);
    const safeTone = String(params.tone || 'Consultivo y ejecutivo').trim().slice(0, 50);
    const safeLang = String(params.lang || 'Español').trim().slice(0, 30);

    if (!safeName || !safeLoc) {
      return res.status(400).json({ error: 'Define el producto/servicio y la ubicación objetivo.' });
    }

    const batchSize = isPaid
      ? Math.max(1, Math.min(10, parseInt(body.batchSize, 10) || 8))
      : Math.max(1, Math.min(5, parseInt(body.batchSize, 10) || 5));

    const excludeEmails = Array.isArray(body.excludeEmails)
      ? body.excludeEmails.slice(0, 40).map(e => String(e).slice(0, 100))
      : [];

    // 3. Model gating & max_tokens cap (Free uses economical perplexity/sonar; Paid unlocks sonar-pro-search)
    const allowedPaidModels = new Set([
      'perplexity/sonar-pro-search',
      'perplexity/sonar-deep-research',
      'perplexity/sonar-pro',
      'perplexity/sonar'
    ]);
    const freeModel = String(process.env.OPENROUTER_FREE_MODEL || 'perplexity/sonar').trim();
    const defaultPaidModel = String(process.env.OPENROUTER_MODEL || 'perplexity/sonar-pro-search').trim();
    const model = isPaid
      ? (allowedPaidModels.has(body.model) ? body.model : defaultPaidModel)
      : freeModel;
    const maxTokens = isPaid ? 3600 : 2000;

    // 4. 15-minute deduplication cache (0 tokens on repeated queries)
    const cacheKey = crypto.createHash('sha256').update(JSON.stringify({
      safeName, safeDesc, safeLoc, safeSector, safeTone, safeLang, batchSize, model, excludeEmails
    })).digest('hex');
    const cached = cacheStore.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return res.status(200).json({
        prospects: cached.prospects,
        model: cached.model,
        cached: true,
        tier: isPaid ? 'paid' : 'free'
      });
    }

    const systemPrompt = [
      'Eres un investigador comercial B2B experto en prospeccion basada en evidencia verificable en la web.',
      'REGLA INQUEBRANTABLE SOBRE CORREOS:',
      '1. Incluye UNICAMENTE organizaciones o profesionales reales cuyo correo electronico aparezca PUBLICADO en una pagina web oficial, directorio verificado o comunicacion publica real.',
      '2. PROHIBIDO inventar o adivinar correos. Si no existe correo publico visible en una URL real, DESCARTA la empresa.',
      '3. Cita la URL exacta en "sourceUrl".',
      '4. Evalua "score" (0-100), "temperature" ("Caliente" >=80, "Tibio" 55-79, "Frio" <55), explica brevemente "whyBuy" (max 2 frases) y redacta un correo breve y directo ("emailSubject", "emailBody" max 90 palabras).',
      '5. Devuelve UNICAMENTE JSON valido sin markdown:',
      '{"prospects":[{"company":"","contactName":"","role":"","email":"","website":"","sourceUrl":"","sector":"","location":"","score":85,"temperature":"Caliente","whyBuy":"","emailSubject":"","emailBody":""}]}'
    ].join('\n');

    const excludeText = excludeEmails.length > 0
      ? '\nNo repitas estos correos: ' + excludeEmails.join(', ')
      : '';

    const userPrompt = [
      'Busca exactamente ' + batchSize + ' prospectos REALES con correo PUBLICO verificable:',
      '- Oferta: ' + safeName,
      '- Beneficio: ' + safeDesc,
      '- Ubicacion: ' + safeLoc,
      '- Sector: ' + safeSector,
      '- Tono: ' + safeTone + ' | Idioma: ' + safeLang,
      excludeText
    ].join('\n');

    const orResp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://prospector-comercial-ia.vercel.app',
        'X-Title': 'Prospector Comercial IA'
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      })
    });

    if (!orResp.ok) {
      let errDetail = 'HTTP ' + orResp.status;
      try {
        const errJson = await orResp.json();
        if (errJson && errJson.error && errJson.error.message) errDetail = errJson.error.message;
      } catch (e) {}
      return res.status(orResp.status).json({ error: 'Error de OpenRouter: ' + errDetail });
    }

    const data = await orResp.json();
    const choice = data && data.choices && data.choices[0] ? data.choices[0] : null;
    const rawContent = (choice && choice.message && choice.message.content)
      ? choice.message.content
      : (choice && choice.message && choice.message.reasoning ? choice.message.reasoning : '');

    const prospects = extractJsonArray(rawContent);
    if (prospects.length > 0) {
      if (cacheStore.size > 100) cacheStore.clear();
      cacheStore.set(cacheKey, { prospects, model, expiresAt: Date.now() + CACHE_TTL_MS });
    }

    return res.status(200).json({
      prospects,
      model,
      cached: false,
      tier: isPaid ? 'paid' : 'free',
      usage: data.usage || null
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Error interno en /api/prospect' });
  }
};
