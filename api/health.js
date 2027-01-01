module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const orKey = String(process.env.OPENROUTER_API_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
  const stripeKey = String(process.env.STRIPE_SECRET_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
  const defaultModel = String(process.env.OPENROUTER_MODEL || 'perplexity/sonar-pro-search').trim();
  return res.status(200).json({
    ok: true,
    configured: orKey.length > 10,
    stripeConfigured: stripeKey.length > 10,
    defaultModel
  });
};
