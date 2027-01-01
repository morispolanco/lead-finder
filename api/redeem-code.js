const crypto = require('crypto');

function signAccessToken(payload) {
  const secret = String(
    process.env.TOKEN_SIGNING_SECRET ||
    process.env.STRIPE_SECRET_KEY ||
    process.env.OPENROUTER_API_KEY ||
    ''
  ).trim();
  if (!secret) return '';
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + sig;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    return res.status(405).json({ exempt: false, error: 'Method Not Allowed. Use POST.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const submitted = String(body.code || '').trim();
    const expected = String(process.env.EXEMPT_ACCESS_CODE || 'Teto2027').trim();

    if (!submitted || submitted.length !== expected.length ||
        !crypto.timingSafeEqual(Buffer.from(submitted), Buffer.from(expected))) {
      return res.status(403).json({ exempt: false, error: 'Código de exoneración inválido.' });
    }

    const accessToken = signAccessToken({
      paid: true,
      exempt: true,
      exp: Date.now() + 365 * 24 * 60 * 60 * 1000
    });

    return res.status(200).json({
      exempt: true,
      accessToken
    });
  } catch (err) {
    return res.status(500).json({ exempt: false, error: err.message || 'Error al validar código.' });
  }
};
