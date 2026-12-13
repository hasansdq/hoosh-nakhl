import "server-only";
import { db } from "@/lib/db";
import type { PaymentSettings } from "@/lib/settings";

// A gateway authority identifies one immutable split. Never derive it again at callback time.
export async function recordPaymentAttempt(orderId: string, authority: string, settings: PaymentSettings,
  amountToman: number, walletPart: number) {
  const data = {
    orderId, authority, amountToman, walletPart,
    merchantId: settings.merchantId,
    sandbox: settings.sandbox && process.env.ZARINPAL_FORCE_REAL !== "1",
  };
  if (amountToman <= 0) throw new Error("invalid gateway amount");
  await db.paymentAttempt.create({ data });
  const result = await db.order.updateMany({
    where: { id: orderId, paymentStatus: "PENDING", status: "PENDING_PAYMENT", paymentAuthority: null,
      verifyAuthority: null, walletSpend: walletPart, total: amountToman + walletPart },
    data: { paymentAuthority: authority, paymentError: null, ...(walletPart === 0 ? { walletHoldUntil: null } : {}) },
  });
  if (!result.count) throw new Error("payment attempt no longer active");
}

export async function failUnissuedOrder(id: string) {
  await db.order.updateMany({
    where: { id, status: "PENDING_PAYMENT", paymentStatus: "PENDING", paymentAuthority: null, verifyAuthority: null },
    data: { status: "PAYMENT_FAILED", paymentStatus: "FAILED", paymentError: "درخواست درگاه تکمیل نشد" },
  });
}
