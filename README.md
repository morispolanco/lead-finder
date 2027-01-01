# Prospector Comercial IA (Vercel + OpenRouter + Stripe + Escudo de Tokens)

Aplicación web de prospección comercial con versión gratuita (correos ocultos), **créditos por temperatura** (Caliente 3 cr / Tibio 2 cr / Frío 1 cr), pago único o suscripción mensual con **Stripe**, y **protección multicapa del consumo de tokens de OpenRouter**.

## Escudo de protección de tokens en `/api/prospect.js`
1. **Límite estricto en modo gratuito:** máx. **1 búsqueda por día por IP** (`FREE_DAILY_SEARCH_LIMIT=1`), tope de **5 prospectos** en 1 solo lote, y enrutamiento automático al modelo económico `perplexity/sonar` (`max_tokens: 2000`).
2. **Desbloqueo de modelos avanzados solo tras pago verificado:** `/api/verify-session` emite un token HMAC-SHA256 válido por 30 días; solo con ese token se habilitan `perplexity/sonar-pro-search` (`max_tokens: 3600`), lotes de hasta 25 prospectos y límite horario (`PAID_HOURLY_SEARCH_LIMIT=12`).
3. **Caché de 15 minutos:** consultas repetidas se sirven desde caché con **0 tokens** consumidos.
4. **Recorte de entradas y bloqueo de origen:** limita la longitud de cada campo (evita *prompt stuffing*) y opcionalmente restringe el origen al dominio definido en `APP_URL`.
5. **Recomendación adicional en OpenRouter:** configura un **Credit Limit** mensual en el panel de OpenRouter sobre la API key que pongas en Vercel como tope duro de seguridad.

## Variables de entorno en Vercel (Framework Preset: Other)
- `OPENROUTER_API_KEY` *(obligatoria)*
- `STRIPE_SECRET_KEY` *(obligatoria para pagos)*
- `OPENROUTER_MODEL` *(opcional, por defecto `perplexity/sonar-pro-search` para usuarios pagos)*
- `OPENROUTER_FREE_MODEL` *(opcional, por defecto `perplexity/sonar` para pruebas gratis)*
- `FREE_DAILY_SEARCH_LIMIT` *(opcional, por defecto `1`)*
- `PAID_HOURLY_SEARCH_LIMIT` *(opcional, por defecto `12`)*
- `TOKEN_SIGNING_SECRET` *(opcional, cadena secreta para firmar tokens HMAC)*
- `APP_URL` *(opcional, bloquea llamadas desde otros dominios)*

- `EXEMPT_ACCESS_CODE` *(opcional, por defecto `Teto2027` — exonera el pago y desbloquea acceso completo mediante `/api/redeem-code`)*
