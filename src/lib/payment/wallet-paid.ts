import "server-only";
import { db } from "@/lib/db";
import { notifyAdmins, notifyCustomer } from "@/lib/notify";
import { notifyChatPaymentSuccess } from "@/lib/chat/payment-chat";
import { grantOrderCashback } from "@/lib/wallet";

/**
 * نهایی‌سازی سفارشی که «تماماً» از کیف پول پرداخت شده است — بدون درگاه بانکی.
 * گیت اتمیک PAID (همان الگوی callback: updateMany شرطی) + عوارض جانبی استاندارد:
 * محبوبیت آیتم‌ها، شمارش کوپن، اعلان‌های لحظه‌ای، کارت چت و در نهایت کش‌بک.
 *
 * (این تابع عمداً در فایلی جدا از lib/wallet.ts زندگی می‌کند تا زنجیرهٔ
 *  wallet → payment-chat → engine → wallet یک import چرخه‌ای نسازد.)
 */
export async function completeWalletPaidOrder(orderId: string): Promise<boolean> {
  const order = await db.order.findUnique({
    where: { id: orderId },
    include: { user: { select: { id: true, phone: true, firstName: true, lastName: true } } },
  });
  if (!order || order.walletSpend !== order.total || order.paymentAuthority) return false;

  const changed = await db.order.updateMany({
    where: { id: orderId, paymentStatus: "PENDING", status: "PENDING_PAYMENT", total: order.total, walletSpend: order.total, paymentAuthority: null, verifyAuthority: null },
    data: {
      cashbackPending: true, walletHoldUntil: null,
      status: "PAID",
      paymentStatus: "PAID",
      paymentRef: `W-${order.orderNumber}`,
      paidAt: new Date(),
      paymentError: null,
    },
  });
  if (changed.count !== 1) return false;

  try {
  await db.orderStatusLog.create({
    data: { orderId, status: "PAID", note: "پرداخت کامل از کیف پول — بدون درگاه بانکی" },
  });

  const items = await db.orderItem.findMany({ where: { orderId } });
  for (const item of items) {
    if (item.menuItemId) {
      await db.menuItem.updateMany({ where: { id: item.menuItemId }, data: { orderCount: { increment: item.quantity } } });
    }
  }
  if (order.couponCode) {
    await db.coupon.updateMany({ where: { code: order.couponCode }, data: { usedCount: { increment: 1 } } });
  }

  await grantOrderCashback(orderId);
  const updated = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: true, statusLogs: { orderBy: { createdAt: "asc" } } },
  });
  const payload = { ...updated, items: updated.items.map((i) => ({ name: i.name, quantity: i.quantity })) };
  const userName = `${order.user.firstName ?? ""} ${order.user.lastName ?? ""}`.trim() || order.user.phone;
  await Promise.allSettled([
    notifyAdmins("order:new-paid", { orderNumber: order.orderNumber, total: order.total, userName, type: order.type }),
    notifyCustomer(order.orderNumber, "customer:order-status", {
      orderNumber: order.orderNumber,
      status: "PAID",
      statusLabel: "پرداخت شد",
      from: order.status,
      to: "PAID",
    }),
    notifyChatPaymentSuccess(payload),
  ]);

  } catch { console.error("[wallet] post-payment follow-up failed"); }
  return true;
}
