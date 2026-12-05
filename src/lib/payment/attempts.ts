import "server-only";
import { db } from "@/lib/db";
import type { PaymentSettings } from "@/lib/settings";

// Preserve every issued authority, including the legacy authority on first retry.
// D1 (local Miniflare + Cloudflare) has no interactive transactions — the same
// statements run sequentially (guard included), which keeps the semantics:
// the double-check on the freshly-read order row stays authoritative for the
// user-facing error, and every write below is a single-statement operation.
export async function recordPaymentAttempt(orderId: string, authority: string, settings: PaymentSettings) {
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
  if (order.paymentStatus === "PAID" || order.status === "CANCELED") throw new Error("این سفارش قابل پرداخت مجدد نیست");
  const data = {
    orderId,
    merchantId: settings.merchantId,
    sandbox: settings.sandbox && process.env.ZARINPAL_FORCE_REAL !== "1",
    amountToman: order.total,
  };
  if (order.paymentAuthority) {
    await db.paymentAttempt.upsert({
      where: { authority: order.paymentAuthority },
      create: { ...data, authority: order.paymentAuthority },
      update: {},
    });
  }
  await db.paymentAttempt.create({ data: { ...data, authority } });
  return db.order.update({
    where: { id: orderId },
    data: { paymentAuthority: authority, paymentStatus: "PENDING", status: "PENDING_PAYMENT", paymentError: null },
  });
}
