import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ok, fail, requireUser, logAudit } from "@/lib/api";
import { getSettings, type PaymentSettings, type GeneralSettings, type CashbackSettings } from "@/lib/settings";
import { closedMessage, dinnerOnlyMessage, isDinnerShiftNow, isOpenNow } from "@/lib/hours";
import { recordPaymentAttempt, failUnissuedOrder } from "@/lib/payment/attempts";
import { zarinpalRequest } from "@/lib/payment/zarinpal";
import { completeWalletPaidOrder } from "@/lib/payment/wallet-paid";
import { spendWalletForOrder } from "@/lib/wallet";
import { getPublicOrigin } from "@/lib/public-url";
import { computePricing } from "@/lib/chat/engine";
import { checkCoupon } from "@/lib/coupons";
import { rateLimit } from "@/lib/auth";
import { formatToman } from "@/lib/fa";

// ============ POST /api/cart/checkout — سبد خرید: ثبت سفارش + درخواست پرداخت (STRICT) ============

interface CartCheckoutBody {
  items?: { itemId?: unknown; quantity?: unknown }[];
  deliveryMethod?: unknown;
  couponCode?: unknown;
  address?: unknown;
  note?: unknown;
  checkoutKey?: string; expectedTotal?: number; expectedWallet?: number; orderNumber?: string;
  useWallet?: unknown;
}

const MAX_QTY_PER_ITEM = 30;

function genOrderNumber(): string {
  return `NK-${Date.now().toString(36).toUpperCase().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
}

export async function POST(req: NextRequest) {
  let creating: string | undefined;
  try {
    const user = await requireUser();
    if (!user) return fail("ابتدا وارد شوید", 401);

    const rl = rateLimit(`pay:${user.id}`, 8, 5 * 60 * 1000);
    if (!rl.ok) return fail("درخواست‌های پرداخت بیش از حد مجاز", 429);

    // ---- گیت ساعات کاری: خارج از ناهار/شام، ثبت سفارش پذیرفته نمی‌شود ----
    const generalGate = await getSettings<GeneralSettings>("general");
    if (!isOpenNow(generalGate.businessHours)) {
      return fail(closedMessage(generalGate.businessHours), 423);
    }

    const body = (await req.json().catch(() => ({}))) as CartCheckoutBody;
    const deliveryMethod = body.deliveryMethod === "PICKUP" ? "PICKUP" : "DELIVERY";
    const address = (typeof body.address === "string" ? body.address : "").trim().slice(0, 500);
    const couponCode = (typeof body.couponCode === "string" ? body.couponCode : "").trim().slice(0, 24);
    const note = typeof body.note === "string" ? body.note.slice(0, 300) : null;
    const useWallet = body.useWallet === true;

    // ---- normalize items ----
    const seen = new Map<string, number>();
    for (const raw of Array.isArray(body.items) ? body.items : []) {
      const itemId = typeof raw?.itemId === "string" ? raw.itemId : null;
      if (!itemId) continue;
      const qty = Math.max(1, Math.min(MAX_QTY_PER_ITEM, Math.floor(Number(raw?.quantity) || 1)));
      seen.set(itemId, Math.min(MAX_QTY_PER_ITEM, (seen.get(itemId) ?? 0) + qty));
    }
    if (seen.size === 0) return fail("سبد خرید شما خالی است");

    if (deliveryMethod === "DELIVERY" && address.length < 10) {
      return fail("برای ارسال با پیک، آدرس کامل الزامی است");
    }

    // ---- verify items exist & available & re-price from DB (never trust client prices) ----
    const ids = [...seen.keys()];
    const menuItems = await db.menuItem.findMany({
      where: { id: { in: ids }, isAvailable: true },
      include: { category: { select: { dinnerOnly: true } } },
    });
    const items = [...seen]
      .map(([itemId, quantity]) => {
        const mi = menuItems.find((m) => m.id === itemId);
        if (!mi) return null;
        return {
          menuItemId: mi.id,
          name: mi.name,
          unitPrice: mi.price,
          quantity,
          lineTotal: mi.price * quantity,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (items.length !== seen.size) {
      return fail("آیتم‌های سبد دیگر معتبر نیستند. لطفاً سبد خود را به‌روز کنید");
    }

    // ---- گیت «فقط شیفت شب»: خارج از سرویس شام، آیتم دسته‌های dinner-only پذیرفته نمی‌شود ----
    const dinnerShiftActive = isDinnerShiftNow(generalGate.businessHours);
    if (!dinnerShiftActive) {
      const blockedNames = menuItems
        .filter((mi) => mi.category.dinnerOnly && seen.has(mi.id))
        .map((mi) => mi.name);
      if (blockedNames.length > 0) {
        return fail(`${dinnerOnlyMessage(generalGate.businessHours)} — ${blockedNames.join("، ")}`, 422, {
          blockedItems: blockedNames,
        });
      }
    }

    const general = await getSettings<GeneralSettings>("general");
    const paymentSettings = await getSettings<PaymentSettings>("payment");
    const cashbackSettings = await getSettings<CashbackSettings>("cashback");

    // ---- coupon: STRICT server-side check ----
    let discount = 0;
    let appliedCouponCode: string | null = null;
    if (couponCode) {
      const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
      const couponCheck = await checkCoupon(couponCode, user.id, subtotal);
      if (!couponCheck.valid) {
        return fail(`کد تخفیف قابل اعمال نیست: ${couponCheck.reason}`);
      }
      discount = couponCheck.discount;
      appliedCouponCode = couponCheck.coupon?.code ?? null;
    }

    // ---- authoritative pricing ----
    const pricing = computePricing(
      {
        items: items.map((i) => ({ itemId: i.menuItemId, name: i.name, price: i.unitPrice, quantity: i.quantity })),
        deliveryMethod,
        address,
        couponCode: appliedCouponCode ?? undefined,
      },
      general,
      discount
    );

    if (general.minOrderAmount > 0 && pricing.subtotal < general.minOrderAmount) {
      return fail(`حداقل مبلغ سفارش ${formatToman(general.minOrderAmount)} است`);
    }

    // ---- کیف پول: انتخابی و اتمیک — حداکثر تا سقف موجودی و مبلغ قابل پرداخت ----
    // (سبد دستی؛ تخفیف هوش فقط به سفارش‌های چت تعلق می‌گیرد)
    const walletUser = await db.user.findUnique({ where: { id: user.id }, select: { walletBalance: true } });
    const walletSpend = useWallet && cashbackSettings.walletEnabled
      ? Math.max(0, Math.min(walletUser?.walletBalance ?? 0, pricing.total))
      : 0;

    if ((body.useWallet === true && !cashbackSettings.walletEnabled) ||
        (body.expectedTotal !== undefined && body.expectedTotal !== pricing.total) ||
        (body.expectedWallet !== undefined && body.expectedWallet !== walletSpend))
      return fail("مبلغ سفارش یا موجودی تغییر کرده است. فاکتور را به‌روز و دوباره تأیید کنید.", 409);
    const checkoutKey = typeof body.checkoutKey === "string" && /^[a-f0-9-]{36}$/i.test(body.checkoutKey)
      ? user.id + ":" + body.checkoutKey : null;
    if (checkoutKey && await db.order.findUnique({ where: { checkoutKey }, select: { id: true } }))
      return fail("این درخواست قبلاً ثبت شده است. وضعیت را در سفارش‌ها بررسی کنید.", 409);

    // ---- create order (PENDING_PAYMENT) with items + status log ----
    // D1 (local Miniflare + Cloudflare) has no interactive transactions, and
    // Prisma runs nested writes inside one — so create sequentially instead
    // (the established D1 pattern in this codebase), with a compensating
    // order-delete on partial failure (cascades items + status logs).
    const order = await db.order.create({
      data: {
        orderNumber: genOrderNumber(), checkoutKey,
        walletHoldUntil: new Date(Date.now()+30*60_000),
        userId: user.id,
        customerPhone: user.phone,
        customerName: `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || null,
        type: deliveryMethod,
        status: "PENDING_PAYMENT",
        address: deliveryMethod === "DELIVERY" ? address : null,
        note,
        subtotal: pricing.subtotal,
        deliveryFee: pricing.deliveryFee,
        taxRate: general.taxPercent / 100,
        taxAmount: pricing.taxAmount,
        discount: pricing.discount,
        couponCode: appliedCouponCode,
        total: pricing.total,
        paymentStatus: "PENDING",
        source: "CART", // سبد خرید دستی سایت — مشمول تخفیف هوش نخل نیست
        // walletSpend عمداً اینجا SET نمی‌شود — تنها نویسندهٔ آن spendWalletForOrder
        // است (claim اتمیک) تا دوبار‌نویسی و دوبار-خرج ممکن نباشد
      },
    });
    try {
      const inserted = await db.orderItem.createMany({
        data: items.map((i) => ({
          orderId: order.id,
          menuItemId: i.menuItemId,
          name: i.name,
          unitPrice: i.unitPrice,
          quantity: i.quantity,
          lineTotal: i.lineTotal,
        })),
      });
      if (inserted.count !== items.length) throw new Error("ثبت ناقص اقلام سفارش");
      await db.orderStatusLog.create({
        data: {
          orderId: order.id,
          status: "PENDING_PAYMENT",
          note: "سفارش از سبد خرید ثبت شد",
        },
      });
    } catch (e) {
      await db.order.delete({ where: { id: order.id } }).catch(() => {});
      throw e;
    }

    // خرج اتمیک از کیف پول — گارد موجودی داخل خود statement است
    if (walletSpend > 0) {
      const spend = await spendWalletForOrder(user.id, order.id, walletSpend);
      if (!spend.ok) {
        await failUnissuedOrder(order.id);
        return fail("موجودی کیف پول شما همین الان تغییر کرد — لطفاً دوباره تلاش کنید", 409, { orderId: order.id });
      }
    }

    creating = order.id;
    // کل مبلغ از کیف پول تامین شد؟ → نهایی‌سازی مستقیم بدون درگاه
    const payable = pricing.total - walletSpend;
    if (payable <= 0) {
      const walletPaid = await completeWalletPaidOrder(order.id);
      if (!walletPaid) {
        await failUnissuedOrder(order.id);
        return fail("نهایی‌سازی سفارش ناموفق بود؛ دوباره تلاش کنید", 500);
      }
      await logAudit(user.id, "PAYMENT_REQUESTED", {
        entity: "order",
        entityId: order.id,
        detail: {
          orderNumber: order.orderNumber,
          total: order.total,
          walletPaid: true,
          walletSpend,
          coupon: appliedCouponCode,
          source: "cart",
        },
      });
      return ok({
        orderId: order.id,
        orderNumber: order.orderNumber,
        total: order.total,
        walletPaid: true,
        walletSpend,
      });
    }

    // ---- request payment (mirrors /api/payment/request) — callback points at
    // the public origin (X-Forwarded-Proto/Host) so ZarinPal returns the
    // visitor to https://domain.tld, not the internal http hop ----
    const callbackUrl =
      paymentSettings.callbackUrl ||
      `${getPublicOrigin(req)}/api/payment/callback`;

    // درگاه فقط «باقی‌مانده بعد از کیف پول» را می‌گیرد
    const payResult = await zarinpalRequest(paymentSettings, {
      amountToman: payable,
      callbackUrl,
      description: `${paymentSettings.description} — سفارش ${order.orderNumber}`,
      mobile: user.phone,
      orderId: order.id,
    });

    if (!payResult.success || !payResult.authority) {
      await failUnissuedOrder(order.id);
      return fail(`خطا در اتصال به درگاه پرداخت: ${payResult.message ?? "نامشخص"}`, 502, {
        orderId: order.id,
        orderNumber: order.orderNumber,
      });
    }

    await recordPaymentAttempt(order.id, payResult.authority, paymentSettings, payable, walletSpend);
    creating = undefined;

    await logAudit(user.id, "PAYMENT_REQUESTED", {
      entity: "order",
      entityId: order.id,
      detail: {
        orderNumber: order.orderNumber,
        total: order.total,
        payable,
        walletSpend,
        simulated: payResult.simulated,
        coupon: appliedCouponCode,
        source: "cart",
      },
    });

    return ok({
      orderId: order.id,
      orderNumber: order.orderNumber,
      total: order.total,
      payable,
      walletSpend,
      authority: payResult.authority,
      simulated: !!payResult.simulated,
      paymentUrl: payResult.paymentUrl ?? undefined,
    });
  } catch (e) {
    if (creating) await failUnissuedOrder(creating).catch(() => console.error("[payment] cleanup pending"));
    console.error("cart checkout error:", e);
    return fail("خطای داخلی در ثبت سفارش", 500);
  }
}
