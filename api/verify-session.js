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
  const stripeKey = String(process.env.STRIPE_SECRET_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
  if (!stripeKey) {
    return res.status(500).json({ paid: false, error: 'Falta STRIPE_SECRET_KEY en Vercel.' });
  }

  const sessionId = String((req.query && req.query.session_id) || '').trim();
  if (!sessionId || !sessionId.startsWith('cs_')) {
    return res.status(400).json({ paid: false, error: 'session_id inválido.' });
  }

  try {
    const stripeResp = await fetch('https://api.stripe.com/v1/checkout/sessions/' + encodeURIComponent(sessionId), {
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + stripeKey }
    });
    const session = await stripeResp.json();
    if (!stripeResp.ok) {
      return res.status(stripeResp.status).json({ paid: false, error: 'No se pudo verificar la sesión en Stripe.' });
    }

    const paid = session.payment_status === 'paid' || session.status === 'complete';
    const credits = parseInt((session.metadata && session.metadata.credits) || '0', 10);
    const billingMode = (session.metadata && session.metadata.billingMode) || session.mode;
    const accessToken = paid
      ? signAccessToken({ paid: true, credits, sid: sessionId, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 })
      : '';

    return res.status(200).json({
      paid,
      credits,
      billingMode,
      accessToken,
      amountTotal: session.amount_total,
      currency: session.currency
    });
  } catch (err) {
    return res.status(500).json({ paid: false, error: err.message || 'Error al verificar pago.' });
  }
};
