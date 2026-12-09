// Pasarela SIMULADA con el mismo contrato que Webpay Plus / Stripe / Mercado Pago:
//  1) el backend crea la transacción y recibe una URL de pago alojada por la pasarela;
//  2) la pasarela confirma el resultado con un webhook firmado (HMAC-SHA256 + marca de tiempo);
//  3) el backend verifica la firma antes de cambiar el estado del pedido.
// Los datos de tarjeta NUNCA llegan al backend: solo viaja un token de transacción.
import crypto from 'node:crypto';

export const WEBHOOK_TOLERANCE_SEC = 300;

export function signPayload(secret, timestamp, rawBody) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export function verifySignature(secret, header, rawBody, now = Date.now()) {
  // header: "t=<unix>,v1=<hex>"
  const parts = Object.fromEntries(String(header || '').split(',').map(p => p.split('=')));
  if (!parts.t || !parts.v1) return { ok: false, reason: 'cabecera de firma ausente o mal formada' };
  if (Math.abs(now / 1000 - Number(parts.t)) > WEBHOOK_TOLERANCE_SEC) return { ok: false, reason: 'marca de tiempo fuera de tolerancia (anti-replay)' };
  const expected = Buffer.from(signPayload(secret, parts.t, rawBody), 'hex');
  const received = Buffer.from(parts.v1, 'hex');
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return { ok: false, reason: 'firma inválida' };
  return { ok: true };
}

export class SimulatedGateway {
  constructor(secret) { this.secret = secret; this.tx = new Map(); }
  createTransaction({ orderId, amountClp }) {
    const token = 'tx_' + crypto.randomBytes(12).toString('hex');
    this.tx.set(token, { orderId, amountClp, status: 'created' });
    return { token, paymentUrl: `https://sandbox.pasarela.example/pay/${token}` };
  }
  // Simula el resultado que la pasarela notifica por webhook.
  buildWebhook(token, outcome = 'approved', eventId = 'evt_' + crypto.randomBytes(8).toString('hex'), timestamp = Math.floor(Date.now() / 1000)) {
    const t = this.tx.get(token);
    const body = JSON.stringify({ id: eventId, type: outcome === 'approved' ? 'payment.approved' : 'payment.rejected', data: { token, orderId: t.orderId, amountClp: t.amountClp } });
    return { body, header: `t=${timestamp},v1=${signPayload(this.secret, timestamp, body)}` };
  }
  refund(token) {
    const t = this.tx.get(token);
    if (!t) throw new Error('transacción desconocida');
    t.status = 'refunded';
    return { refunded: true, token };
  }
  // Cobro recurrente con el token guardado en la pasarela (no hay datos de tarjeta en Skillio).
  chargeRecurring(payToken, failuresLeft) { return failuresLeft > 0 ? { approved: false } : { approved: true }; }
}
