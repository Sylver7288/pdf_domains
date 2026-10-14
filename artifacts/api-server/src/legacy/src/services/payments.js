import { db, tx, logActivity } from '../db.js';

// Marks an order as paid and upgrades its owner to Pro. The same function is used by the
// checkout callback and the webhook, so whichever arrives first wins and the other is a no-op.
// `expectedUserId` is set for the checkout callback so one user cannot claim another user's order.
export function activateProForOrder({ orderId, paymentId, via, expectedUserId = null, paidAmount = null }) {
  return tx(() => {
    const pay = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ?').get(orderId);
    if (!pay) return { ok: false, reason: 'unknown_order' };
    if (expectedUserId !== null && pay.user_id !== expectedUserId) return { ok: false, reason: 'wrong_user' };
    // The paid amount must always be known and equal to what the server asked for.
    if (paidAmount === null || paidAmount === undefined || Number(paidAmount) !== pay.amount) {
      return { ok: false, reason: paidAmount == null ? 'amount_missing' : 'amount_mismatch', userId: pay.user_id };
    }

    if (pay.status === 'paid') return { ok: pay.user_id !== null, already: true, userId: pay.user_id };

    const used = db.prepare('SELECT id FROM payments WHERE razorpay_payment_id = ? AND id != ?').get(paymentId, pay.id);
    if (used) return { ok: false, reason: 'payment_reused', userId: pay.user_id };

    const now = Date.now();
    db.prepare("UPDATE payments SET status = 'paid', razorpay_payment_id = ?, verified_via = ?, paid_at = ? WHERE id = ?")
      .run(paymentId, via, now, pay.id);
    // The money is always recorded. If the account was deleted in the meantime there is nobody to upgrade.
    if (pay.user_id === null) return { ok: false, reason: 'user_deleted' };
    db.prepare("UPDATE users SET plan = 'pro', plan_activated_at = ? WHERE id = ?").run(now, pay.user_id);
    logActivity(pay.user_id, 'upgrade', 'Upgraded to Pro (' + via + ', order ' + orderId + ')');
    return { ok: true, already: false, userId: pay.user_id };
  });
}

export const paymentView = (p) => ({
  id: p.id,
  orderId: p.razorpay_order_id,
  paymentId: p.razorpay_payment_id,
  amount: p.amount,
  currency: p.currency,
  status: p.status,
  verifiedVia: p.verified_via,
  createdAt: p.created_at,
  paidAt: p.paid_at,
});
