import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getSettings, type PaymentSettings } from "@/lib/settings";
import { zarinpalVerify } from "@/lib/payment/zarinpal";
import { grantOrderCashback } from "@/lib/wallet";
import { notifyAdmins, notifyCustomer } from "@/lib/notify";
import { notifyChatPaymentSuccess, notifyChatPaymentFailed } from "@/lib/chat/payment-chat";
import { publicUrl } from "@/lib/public-url";

export async function GET(req: NextRequest) {
  const redirect = (path: string) => Response.redirect(publicUrl(req, path), 302);
  try {
    const url = new URL(req.url);
    const authority = url.searchParams.get("Authority") ?? url.searchParams.get("authority");
    const status = (url.searchParams.get("Status") ?? url.searchParams.get("status") ?? "").toUpperCase();
    if (!authority) return redirect("/?payment=failed&reason=noauth");
    if (authority.startsWith("SIM-")) return redirect("/?payment=failed&reason=stale");
    const attempt = await db.paymentAttempt.findUnique({ where: { authority } });
    const order = await db.order.findFirst({
      where: attempt ? { id: attempt.orderId } : { paymentAuthority: authority },
      include: { user: { select: { firstName: true, lastName: true, phone: true } } },
    });
    if (!order) return redirect("/?payment=failed&reason=notfound");
    const success = () => redirect(`/?payment=success&order=${encodeURIComponent(order.orderNumber)}`);
    const pending = () => redirect(`/?payment=failed&order=${encodeURIComponent(order.orderNumber)}&reason=pending`);
    if (order.status === "CANCELED") return redirect("/?payment=failed&reason=canceled");
    if (order.paymentStatus === "PAID") return success();
    const part = attempt?.walletPart ?? 0;
    const amountToman = attempt?.amountToman ?? order.total;
    // Legacy, entirely bank-paid authorities remain valid across the old retry flow.
    const legacy = attempt?.walletPart == null && !order.walletSpend && amountToman === order.total;
    if (order.paymentStatus !== "PENDING" || order.status !== "PENDING_PAYMENT" ||
        (!legacy && order.paymentAuthority !== authority) || (order.walletSpend ?? 0) !== part ||
        amountToman <= 0 || amountToman + part !== order.total)
      return redirect("/?payment=failed&reason=stale");
    if (status !== "OK" && (status !== "NOK" || order.paymentAuthority !== authority || order.verifyAuthority))
      return pending();
    if (status === "OK") {
      const locked = await db.order.updateMany({
        where: { id: order.id, paymentAuthority: order.paymentAuthority, status: "PENDING_PAYMENT",
          paymentStatus: "PENDING", walletSpend: part,
          OR: [{ verifyAuthority: null }, { verifyAuthority: authority, verifyStarted: { lt: new Date(Date.now()-60_000) } }] },
        data: { verifyAuthority: authority, verifyStarted: new Date(), paymentError: "تأیید بانکی در حال بررسی است؛ دوباره پرداخت نکنید" },
      });
      if (!locked.count) {
        const latest = await db.order.findUniqueOrThrow({ where: { id: order.id } });
        return latest.paymentStatus === "PAID" ? success() : pending();
      }
    }
    const saved = await getSettings<PaymentSettings>("payment");
    const settings = attempt ? { ...saved, merchantId: attempt.merchantId, sandbox: attempt.sandbox } : saved;
    const verify = status === "OK"
      ? await zarinpalVerify(settings, { amountToman, authority })
      : { success: false, message: "پرداخت لغو شد یا ناموفق بود", refId: undefined, cardPan: undefined };

    // A transport failure is not proof of non-payment. Recheck using the same authority.
    if (status === "OK" && !verify.success && (!("code" in verify) || verify.code !== -51)) return pending();
    const changed = await db.order.updateMany({
      where: { id: order.id, paymentStatus: { not: "PAID" }, status: "PENDING_PAYMENT",
        walletSpend: part, paymentAuthority: order.paymentAuthority, verifyAuthority: status === "OK" ? authority : null },
      data: verify.success ? {
        cashbackPending: true, walletHoldUntil: null, verifyAuthority: null, verifyStarted: null,
        status: "PAID", paymentStatus: "PAID", paymentAuthority: authority,
        paymentRef: verify.refId ? String(verify.refId) : null,
        paymentCard: verify.cardPan ?? null, paidAt: new Date(), paymentError: null,
      } : { status: "PAYMENT_FAILED", paymentStatus: "FAILED", paymentError: verify.message ?? "تأیید پرداخت ناموفق بود" },
    });
    if (changed.count) {
      try {
      await db.orderStatusLog.create({ data: {
        orderId: order.id, status: verify.success ? "PAID" : "PAYMENT_FAILED",
        note: verify.success ? `پرداخت تأیید شد — کد رهگیری ${verify.refId ?? "-"}` : verify.message ?? "خطای تأیید پرداخت",
      } });
      if (verify.success) {
        const items = await db.orderItem.findMany({ where: { orderId: order.id } });
        for (const item of items) if (item.menuItemId) {
          await db.menuItem.updateMany({ where: { id: item.menuItemId }, data: { orderCount: { increment: item.quantity } } });
        }
        if (order.couponCode) await db.coupon.updateMany({ where: { code: order.couponCode }, data: { usedCount: { increment: 1 } } });
        // کش‌بک این سفارش (در صورت فعال بودن) — فقط همین یک برندهٔ گیت PAID به اینجا می‌رسد
        await grantOrderCashback(order.id);
      }
      const updated = await db.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true, statusLogs: { orderBy: { createdAt: "asc" } } } });
      // Notification failure cannot undo or misreport an already recorded payment.
      const payload = { ...updated, items: updated.items.map(i => ({ name: i.name, quantity: i.quantity })) };
      await Promise.allSettled(verify.success ? [
        notifyAdmins("order:new-paid", { orderNumber: order.orderNumber, total: order.total, userName: `${order.user.firstName ?? ""} ${order.user.lastName ?? ""}`.trim() || order.user.phone, type: order.type }),
        notifyCustomer(order.orderNumber, "customer:order-status", { orderNumber: order.orderNumber, status: "PAID", statusLabel: "پرداخت شد", from: order.status, to: "PAID" }),
        notifyChatPaymentSuccess(payload),
      ] : [notifyChatPaymentFailed(payload)]);
      } catch { console.error("[payment] follow-up failed after committed transition"); }
    }
    const current = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    if (current.paymentStatus === "PAID") return success();
    if (current.verifyAuthority) return pending();
    return redirect(`/?payment=failed&order=${encodeURIComponent(order.orderNumber)}&reason=${status === "OK" ? "verify" : "canceled"}`);
  } catch {
    console.error("[payment] callback interrupted");
    return redirect("/?payment=failed&reason=pending");
  }
}

// Docker calls this over loopback. Never accept an order or amount from the caller.
export async function POST(req: NextRequest) {
  const key = process.env.ADMIN_NOTIFY_KEY;
  if (!key || key.length < 16 || req.headers.get("x-notify-key") !== key)
    return new Response(null, { status: 403 });
  const now = Date.now();
  const expired = await db.order.updateMany({
    where: { status: "PENDING_PAYMENT", paymentStatus: "PENDING", verifyAuthority: null,
      walletHoldUntil: { lte: new Date(now) } },
    data: { status: "PAYMENT_FAILED", paymentStatus: "FAILED", paymentError: "مهلت پرداخت پایان یافت؛ اعتبار رزروشده آزاد شد" },
  });
  const credits = await db.order.findMany({
    where: { cashbackPending: true, paymentStatus: "PAID", status: { not: "CANCELED" } },
    select: { id: true }, orderBy: { updatedAt: "asc" }, take: 10,
  });
  for (const row of credits) await grantOrderCashback(row.id);
  const retry = await db.order.findFirst({
    where: { status: "PENDING_PAYMENT", paymentStatus: "PENDING", verifyStarted: { lt: new Date(now-90_000) },
      verifyAuthority: { not: null } }, orderBy: { verifyStarted: "asc" }, select: { verifyAuthority: true },
  });
  if (retry?.verifyAuthority) {
    const url = new URL(req.url);
    url.search = new URLSearchParams({ Authority: retry.verifyAuthority, Status: "OK" }).toString();
    await GET(new NextRequest(url));
  }
  return Response.json({ expired: expired.count, checked: !!retry, credits: credits.length });
}
