import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ok, fail, requireUser, logAudit } from "@/lib/api";
import { getSettings, type PaymentSettings, type GeneralSettings, type CashbackSettings } from "@/lib/settings";
import { closedMessage, dinnerOnlyMessage, isDinnerShiftNow, isOpenNow } from "@/lib/hours";
import { recordPaymentAttempt, failUnissuedOrder } from "@/lib/payment/attempts";
import { zarinpalRequest, startPayUrl } from "@/lib/payment/zarinpal";
import { completeWalletPaidOrder } from "@/lib/payment/wallet-paid";
import { spendWalletForOrder } from "@/lib/wallet";
import { getPublicOrigin } from "@/lib/public-url";
import { parseDraft, computePricing, computeAiDiscount } from "@/lib/chat/engine";
import { notifyChatPaymentFailed, notifyChatPaymentPending } from "@/lib/chat/payment-chat";
import { checkCoupon } from "@/lib/coupons";
import { rateLimit } from "@/lib/auth";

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

    // ---- گیت ساعات کاری: خارج از ناهار/شام، پرداخت و ثبت سفارش پذیرفته نمی‌شود ----
    const generalGate = await getSettings<GeneralSettings>("general");
    if (!isOpenNow(generalGate.businessHours)) {
      return fail(closedMessage(generalGate.businessHours), 423);
    }

    const body = (await req.json().catch(() => ({}))) as {
      sessionId?: string;
      address?: string;
      note?: string;
      retry?: boolean; // re-request payment for the session's existing unpaid order
      checkoutKey?: string; expectedTotal?: number; expectedWallet?: number; orderNumber?: string;
      useWallet?: boolean; // spend from the wallet balance toward this order
    };

    // find active chat session
    const session = await db.chatSession.findFirst({
      where: { userId: user.id, status: "ACTIVE" },
      orderBy: { updatedAt: "desc" },
    });
    if (!session) return fail("گفتگوی فعالی یافت نشد. با هوش نخل سفارش خود را ثبت کنید");

    // ---------- retry mode: same unpaid order, fresh gateway session ----------
    if (body.retry) {
      if (!session.orderId) return fail("سفارشی برای پرداخت مجدد یافت نشد");
      const retryOrder = await db.order.findFirst({
        where: { id: session.orderId, userId: user.id },
        include: { items: true },
      });
      if (!retryOrder) return fail("سفارش یافت نشد", 404);
      if (retryOrder.paymentStatus === "PAID" || retryOrder.status === "PAID" || retryOrder.status === "DELIVERED") {
        return fail("این سفارش قبلاً پرداخت شده است");
      }
      if (retryOrder.status === "CANCELED") {
        return fail("این سفارش لغو شده است — لطفاً فاکتور جدید ثبت کنید");
      }

      const paymentSettings0 = await getSettings<PaymentSettings>("payment");
      if (body.orderNumber !== retryOrder.orderNumber || retryOrder.verifyAuthority)
        return fail("وضعیت سفارش تغییر کرده یا در حال بررسی است. سفارش‌ها را به‌روز کنید.", 409);
      const held = retryOrder.walletSpend;
      if (retryOrder.paymentStatus === "PENDING" && retryOrder.paymentAuthority) {
        const authority = retryOrder.paymentAuthority;
        const previous = await db.paymentAttempt.findUnique({ where: { authority } });
        if (previous && (previous.amountToman !== retryOrder.total - held || previous.orderId !== retryOrder.id))
          return fail("پرداخت نیاز به بررسی پشتیبانی دارد",409);
        if (body.expectedWallet !== held || body.expectedTotal !== retryOrder.total)
          return fail("یک پرداخت باز دارید. ابتدا همان پرداخت را تکمیل یا لغو کنید.",409);
        const simulated = authority.startsWith("SIM-");
        return ok({ orderId: retryOrder.id, orderNumber: retryOrder.orderNumber, total: retryOrder.total,
          walletSpend: held, payable: retryOrder.total-held, simulated, authority,
          paymentUrl: simulated ? undefined : startPayUrl({ ...paymentSettings0, sandbox: previous?.sandbox ?? paymentSettings0.sandbox }, authority) });
      }
      if (retryOrder.paymentStatus !== "FAILED" || held)
        return fail("پرداخت هنوز در حال پردازش است",409);
      const cashback0 = await getSettings<CashbackSettings>("cashback");
      const retryWalletSpend = body.useWallet === true && cashback0.walletEnabled
        ? Math.min(user.walletBalance, retryOrder.total) : 0;
      if (body.expectedWallet !== retryWalletSpend || body.expectedTotal !== retryOrder.total)
        return fail("مبلغ یا اعتبار تغییر کرده است. صفحه را به‌روز کنید.",409);
      const claimed = await db.order.updateMany({
        where: { id: retryOrder.id, userId: user.id, status: "PAYMENT_FAILED", paymentStatus: "FAILED",
          walletSpend: 0, verifyAuthority: null, user: { walletBalance: { gte: retryWalletSpend } } },
        data: { paymentAuthority: null, status: "PENDING_PAYMENT", paymentStatus: "PENDING", paymentError: null,
          walletSpend: retryWalletSpend, walletHoldUntil: new Date(Date.now()+30*60_000) },
      });
      if (!claimed.count) return fail("وضعیت پرداخت تغییر کرد",409);
      creating = retryOrder.id;
      const callbackUrl0 =
        paymentSettings0.callbackUrl || `${getPublicOrigin(req)}/api/payment/callback`;
      // کیف پولِ خرج‌شدهٔ این سفارش از قبل کنار گذاشته شده — مبلغ درگاه فقط باقی‌مانده است
      const payable0 = Math.max(0, retryOrder.total - retryWalletSpend);
      if (payable0 === 0) {
        const walletPaid = await completeWalletPaidOrder(retryOrder.id);
        if (walletPaid) {
          return ok({ orderId: retryOrder.id, orderNumber: retryOrder.orderNumber, total: retryOrder.total, walletSpend: retryWalletSpend, walletPaid: true });
        }
        await failUnissuedOrder(retryOrder.id);
        return fail("نهایی‌سازی سفارش ناموفق بود؛ دوباره تلاش کنید", 500);
      }
      const payResult0 = await zarinpalRequest(paymentSettings0, {
        amountToman: payable0,
        callbackUrl: callbackUrl0,
        description: `${paymentSettings0.description} — پرداخت مجدد سفارش ${retryOrder.orderNumber}`,
        mobile: user.phone,
        orderId: retryOrder.id,
      });

      if (!payResult0.success || !payResult0.authority) {
        await failUnissuedOrder(retryOrder.id);
        return fail(`خطا در اتصال به درگاه پرداخت: ${payResult0.message ?? "نامشخص"}`, 502);
      }

      await recordPaymentAttempt(retryOrder.id, payResult0.authority, paymentSettings0, payable0, retryWalletSpend);
      creating = undefined;
      await db.orderStatusLog.create({
        data: { orderId: retryOrder.id, status: "PENDING_PAYMENT", note: "درخواست پرداخت مجدد از هوش نخل" },
      });
      // chat: keep the unpaid tracking card (retry + edit options) fresh
      await notifyChatPaymentPending({
        ...retryOrder, status: "PENDING_PAYMENT", paymentStatus: "PENDING", paymentError: null, walletSpend: retryWalletSpend,
        items: retryOrder.items.map((i) => ({ name: i.name, quantity: i.quantity })),
        statusLogs: [{ status: "PENDING_PAYMENT", createdAt: new Date() }],
      });

      return ok({
        orderId: retryOrder.id,
        orderNumber: retryOrder.orderNumber,
        total: retryOrder.total,
        payable: payable0,
        walletSpend: retryWalletSpend,
        authority: payResult0.authority,
        simulated: !!payResult0.simulated,
        paymentUrl: payResult0.paymentUrl ?? undefined,
      });
    }

    const draft = parseDraft(session.draft);
    if (!draft.items || draft.items.length === 0) {
      return fail("سبد سفارش شما خالی است");
    }
    if (!draft.deliveryMethod) {
      return fail("ابتدا روش تحویل (پیک یا بیرونبر) را مشخص کنید");
    }

    // address override from UI (final confirmation box)
    const address = (body.address ?? draft.address ?? "").trim();
    if (draft.deliveryMethod === "DELIVERY" && address.length < 10) {
      return fail("برای ارسال با پیک، آدرس کامل الزامی است");
    }

    // verify items exist & available & re-price from DB (never trust draft prices)
    const menuItems = await db.menuItem.findMany({
      where: { isAvailable: true },
      include: { category: { select: { dinnerOnly: true } } },
    });
    const items = draft.items
      .map((d) => {
        const mi = menuItems.find((m) => m.id === d.itemId);
        if (!mi) return null;
        const qty = Math.max(1, Math.min(30, d.quantity));
        return {
          menuItemId: mi.id,
          name: mi.name,
          unitPrice: mi.price, // authoritative price from DB
          quantity: qty,
          lineTotal: mi.price * qty,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (items.length !== draft.items.length) return fail("آیتم‌های سبد دیگر معتبر نیستند. لطفاً دوباره انتخاب کنید");

    // ---- گیت «فقط شیفت شب»: خارج از سرویس شام، آیتم دسته‌های dinner-only پذیرفته نمی‌شود ----
    if (!isDinnerShiftNow(generalGate.businessHours)) {
      const blockedNames = menuItems
        .filter((mi) => mi.category.dinnerOnly && items.some((it) => it.menuItemId === mi.id))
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

    // recompute with authoritative data
    const authoritativeDraft = {
      items: items.map((i) => ({ itemId: i.menuItemId, name: i.name, price: i.unitPrice, quantity: i.quantity })),
      deliveryMethod: draft.deliveryMethod,
      address,
      couponCode: draft.couponCode,
    };

    // validate & apply coupon (server-side authoritative check)
    let discount = 0;
    let appliedCouponCode: string | null = null;
    if (draft.couponCode) {
      const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
      const couponCheck = await checkCoupon(draft.couponCode, user.id, subtotal);
      if (!couponCheck.valid) {
        return fail(`کد تخفیف قابل اعمال نیست: ${couponCheck.reason}`);
      }
      discount = couponCheck.discount;
      appliedCouponCode = couponCheck.coupon?.code ?? null;
    }

    // ---- تخفیف هوش نخل: فقط سفارش‌های ثبت‌شده از گفتگو (این مسیر) — سبد دستی مشمول نیست ----
    const subtotalAfterCoupon = items.reduce((s, i) => s + i.lineTotal, 0) - discount;
    const aiDiscount = computeAiDiscount(general, Math.max(0, subtotalAfterCoupon), "AI");

    const pricing = computePricing(authoritativeDraft, general, discount, aiDiscount);

    if (general.minOrderAmount > 0 && pricing.subtotal < general.minOrderAmount) {
      return fail(`حداقل مبلغ سفارش ${general.minOrderAmount.toLocaleString("en-US")} تومان است`);
    }

    // ---- کیف پول: انتخابی و اتمیک — حداکثر تا سقف موجودی و مبلغ قابل پرداخت ----
    const walletUser = await db.user.findUnique({ where: { id: user.id }, select: { walletBalance: true } });
    const wantsWallet = body.useWallet === true && cashbackSettings.walletEnabled;
    const walletSpend = wantsWallet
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

    // create order
    // D1 (local Miniflare + Cloudflare) has no interactive transactions, and
    // Prisma runs nested writes inside one — create sequentially instead (the
    // established D1 pattern here), with a compensating order-delete on
    // partial failure (cascades items + status logs).
    const order = await db.order.create({
      data: {
        orderNumber: genOrderNumber(), checkoutKey,
        walletHoldUntil: new Date(Date.now()+30*60_000),
        userId: user.id,
        type: draft.deliveryMethod,
        status: "PENDING_PAYMENT",
        // اسنپ‌شات اطلاعات مشتری هنگام ثبت — مبنای پنل مدیریت و فاکتور باران؛
        // حتی اگر مشتری بعداً پروفایلش را تغییر دهد، سوابق تاریخی دست‌نخورده می‌ماند
        customerPhone: user.phone,
        customerName: `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || null,
        address: draft.deliveryMethod === "DELIVERY" ? address : null,
        note: body.note?.slice(0, 300) ?? null,
        subtotal: pricing.subtotal,
        deliveryFee: pricing.deliveryFee,
        taxRate: general.taxPercent / 100,
        taxAmount: pricing.taxAmount,
        discount: pricing.discount,
        couponCode: appliedCouponCode,
        total: pricing.total,
        paymentStatus: "PENDING",
        source: "AI", // این مسیر = ثبت سفارش از گفتگوی هوش نخل
        aiDiscount: pricing.aiDiscount,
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
          note: "سفارش ایجاد شد — در انتظار پرداخت",
        },
      });
    } catch (e) {
      await db.order.delete({ where: { id: order.id } }).catch(() => {});
      throw e;
    }

    // خرج اتمیک از کیف پول — گارد موجودی داخل خود statement است؛ اگر رقابت
    // هم‌زمان موجودی را کم کرده باشد، وضعیت ناموفق ثبت می‌شود
    if (walletSpend > 0) {
      const spend = await spendWalletForOrder(user.id, order.id, walletSpend);
      if (!spend.ok) {
        await failUnissuedOrder(order.id);
        return fail("موجودی کیف پول شما همین الان تغییر کرد — لطفاً دوباره تلاش کنید", 409, { orderId: order.id });
      }
    }

    creating = order.id;
    // Only the unchanged draft may be issued; concurrent tabs cannot spend it twice.
    const linked = await db.chatSession.updateMany({
      where: { id: session.id, draft: session.draft, status: "ACTIVE", userId: user.id },
      data: { stage: "TRACKING", orderId: order.id, draft: JSON.stringify({ items: [] }) },
    });

    if (!linked.count) {
      await failUnissuedOrder(order.id);
      return fail("سبد گفتگو تغییر کرده است. آخرین فاکتور را بررسی کنید.",409);
    }
    // کل مبلغ از کیف پول تامین شده — نهایی‌سازی بدون درگاه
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
          aiDiscount: pricing.aiDiscount,
          source: "ai",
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

    const orderWithItems = await db.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { items: true },
    });

    // request payment — the callback MUST point at the public origin the
    // visitor's browser sees (https://domain.tld behind the DirectAdmin proxy),
    // NOT the internal loopback hop the request came through.
    const callbackUrl =
      paymentSettings.callbackUrl ||
      `${getPublicOrigin(req)}/api/payment/callback`;

    // درگاه فقط «باقی‌مانده بعد از کیف پول» را می‌گیرد — مبلغ PaymentAttempt همان
    // مبلغ واقعی درگاه است تا تطبیق verify در callback درست کار کند
    const payResult = await zarinpalRequest(paymentSettings, {
      amountToman: payable,
      callbackUrl,
      description: `${paymentSettings.description} — سفارش ${order.orderNumber}`,
      mobile: user.phone,
      orderId: order.id,
    });

    if (!payResult.success || !payResult.authority) {
      await failUnissuedOrder(order.id);
      const failed = await db.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true, statusLogs: true } });
      if (failed.status === "PAYMENT_FAILED") await notifyChatPaymentFailed(failed);
      return fail(`خطا در اتصال به درگاه پرداخت: ${payResult.message ?? "نامشخص"}`, 502, { orderId: order.id, orderNumber: order.orderNumber });
    }

    await recordPaymentAttempt(order.id, payResult.authority, paymentSettings, payable, walletSpend);
    creating = undefined;

    // chat: "در انتظار پرداخت" card right after the invoice — if the gateway is
    // abandoned, this is what the customer sees on return (with retry + edit)
    await notifyChatPaymentPending({
      ...orderWithItems,
      items: orderWithItems.items.map((i) => ({ name: i.name, quantity: i.quantity })),
      statusLogs: [{ status: "PENDING_PAYMENT", createdAt: new Date() }],
    });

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
        aiDiscount: pricing.aiDiscount,
        source: "ai",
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
    console.error("payment request error:", e);
    return fail("خطای داخلی در ایجاد پرداخت", 500);
  }
}
