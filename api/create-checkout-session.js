const PLAN_CATALOG = {
  pack_15:  { mode: 'payment',      credits: 15,  cents: 1500, name: 'Prospector IA — Paquete 15 créditos' },
  pack_30:  { mode: 'payment',      credits: 30,  cents: 2700, name: 'Prospector IA — Paquete 30 créditos' },
  pack_60:  { mode: 'payment',      credits: 60,  cents: 4800, name: 'Prospector IA — Paquete 60 créditos' },
  pack_120: { mode: 'payment',      credits: 120, cents: 8400, name: 'Prospector IA — Paquete 120 créditos' },
  sub_25:   { mode: 'subscription', credits: 25,  cents: 1900, name: 'Prospector IA — Plan Starter (25 créditos/mes)' },
  sub_60:   { mode: 'subscription', credits: 60,  cents: 3900, name: 'Prospector IA — Plan Pro (60 créditos/mes)' },
  sub_150:  { mode: 'subscription', credits: 150, cents: 8900, name: 'Prospector IA — Plan Agencia (150 créditos/mes)' }
};

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed. Use POST.' });
  }

  const stripeKey = String(process.env.STRIPE_SECRET_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
  if (!stripeKey) {
    return res.status(500).json({
      error: 'Falta configurar STRIPE_SECRET_KEY en las variables de entorno de Vercel.'
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const plan = PLAN_CATALOG[body.planId];
    if (!plan) {
      return res.status(400).json({ error: 'Plan de créditos inválido.' });
    }

    const proto = req.headers['x-forwarded-proto'] || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const baseUrl = String(process.env.APP_URL || (proto + '://' + host)).replace(/\/$/, '');

    const form = new URLSearchParams();
    form.append('mode', plan.mode);
    form.append('success_url', baseUrl + '/?session_id={CHECKOUT_SESSION_ID}');
    form.append('cancel_url', baseUrl + '/?canceled=1');
    form.append('line_items[0][quantity]', '1');
    form.append('line_items[0][price_data][currency]', 'usd');
    form.append('line_items[0][price_data][unit_amount]', String(plan.cents));
    form.append('line_items[0][price_data][product_data][name]', plan.name);
    form.append('line_items[0][price_data][product_data][description]', 'Créditos por temperatura: Caliente 3 cr ($3), Tibio 2 cr ($2), Frío 1 cr ($1).');
    if (plan.mode === 'subscription') {
      form.append('line_items[0][price_data][recurring][interval]', 'month');
    }
    form.append('metadata[planId]', String(body.planId));
    form.append('metadata[credits]', String(plan.credits));
    form.append('metadata[billingMode]', plan.mode);

    const stripeResp = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + stripeKey,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: form.toString()
    });

    const data = await stripeResp.json();
    if (!stripeResp.ok || !data.url) {
      const msg = (data && data.error && data.error.message) ? data.error.message : ('Stripe HTTP ' + stripeResp.status);
      return res.status(stripeResp.status).json({ error: 'Error de Stripe: ' + msg });
    }

    return res.status(200).json({ url: data.url, sessionId: data.id });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Error interno al crear sesión de Stripe.' });
  }
};
