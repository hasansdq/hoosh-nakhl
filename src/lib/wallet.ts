import "server-only";
import { db } from "@/lib/db";
import { getSettings, type CashbackSettings, type GeneralSettings, type SMSSettings } from "@/lib/settings";
import { sendGenericSms } from "@/lib/sms";
import { formatToman } from "@/lib/fa";

// ============ Wallet & Cashback (کیف پول و کش‌بک) ============
//
// Migration 0012 couples guarded order transitions to balances and ledger rows.
export const REFUND_TYPE = "REFUND" as const;
export const WALLET_TX_TYPES = ["CASHBACK", "SPEND", REFUND_TYPE, "ADMIN_ADJUST", "CASHBACK_REVERSE"] as const;

export const WALLET_TX_LABELS: Record<string, string> = {
  CASHBACK: "کش‌بک سفارش",
  SPEND: "پرداخت از کیف پول",
  REFUND: "بازگشت به کیف پول",
  ADMIN_ADJUST: "تنظیم توسط مدیر",
  CASHBACK_REVERSE: "بازپس‌گیری کش‌بک",
};

/** برچسب نمایشی تراکنش (با فال‌بک خودِ type) */
export function walletTxLabel(type: string): string {
  return WALLET_TX_LABELS[type] ?? type;
}

// ============ Cashback: pure computation ============

/**
 * مبنای واجد شرایط کش‌بک: جمع اقلامی که دستهٔ آن‌ها جزو دسته‌های مستثنا
 * نیست؛ سهم تخفیف‌ها (کوپن + تخفیف هوش) به نسبت همان اقلام کسر می‌شود
 * تا هیچ‌وقت روی بخش تخفیف‌خوردهٔ سبد کش‌بک داده نشود.
 */
export function computeCashbackBase(
  order: { subtotal: number; discount: number; aiDiscount: number },
  items: { lineTotal: number; menuItemId: string | null }[],
  categoryByMenuItemId: Map<string, string>,
  excludedCategoryIds: string[]
): number {
  const excluded = new Set(excludedCategoryIds);
  let eligible = 0;
  for (const it of items) {
    const cat = it.menuItemId ? categoryByMenuItemId.get(it.menuItemId) : undefined;
    // اقلام بدون پیوند منو (حذف‌شده/legacy) قابل دسته‌بندی نیستند → شامل می‌شوند
    if (cat && excluded.has(cat)) continue;
    eligible += it.lineTotal;
  }
  if (eligible <= 0) return 0;
  const net = Math.max(0, order.subtotal - order.discount - order.aiDiscount);
  const share = order.subtotal > 0 ? net / order.subtotal : 1;
  return Math.round(eligible * share);
}

/** مقدار کش‌بک نهایی (تومان) — سقف‌دار و گردشده؛ ۰ یعنی تعلق نمی‌گیرد */
export function computeCashbackAmount(base: number, settings: CashbackSettings): number {
  if (base <= 0 || settings.percent <= 0) return 0;
  let amount = Math.round((base * settings.percent) / 100);
  if (settings.maxPerOrder > 0) amount = Math.min(amount, settings.maxPerOrder);
  return amount;
}

// ============ Cashback: grant (exactly-once) ============

/**
 * اعطای کش‌بک یک سفارش پرداخت‌شده + پیامک اطلاع‌رسانی (در صورت روشن بودن).
 * idempotent: اگر قبلاً برای این سفارش کش‌بک ثبت شده باشد، هیچ کاری نمی‌کند.
 * فراخوانی آن فقط در سمتِ برندهٔ گیت PAID (callback changed.count / simulate /
 * پرداخت کامل از کیف پول) انجام می‌شود — همان الگوی D1 مسیر پرداخت.
 */
export async function grantOrderCashback(orderId: string): Promise<{ amount: number; balance: number } | null> {
  try {
    const [order, cashback, smsSettings, general] = await Promise.all([
      db.order.findUnique({
        where: { id: orderId },
        include: { user: { select: { id: true, phone: true, firstName: true, lastName: true } } },
      }),
      getSettings<CashbackSettings>("cashback"),
      getSettings<SMSSettings>("sms"),
      getSettings<GeneralSettings>("general"),
    ]);
    if (!order || !order.cashbackPending || order.status === "CANCELED" || order.paymentStatus !== "PAID") return null;
    const skip = async () => {
      await db.order.updateMany({ where: { id: orderId, cashbackPending: true }, data: { cashbackPending: false } });
      return null;
    };
    if (!cashback.enabled || cashback.percent <= 0 || order.total < cashback.minOrderTotal || order.cashbackAmount > 0) return skip();

    const items = await db.orderItem.findMany({
      where: { orderId },
      select: { lineTotal: true, menuItemId: true },
    });
    const menuItemIds = items.map((i) => i.menuItemId).filter((x): x is string => !!x);
    const categoryByMenuItemId = new Map<string, string>();
    if (menuItemIds.length > 0) {
      const mis = await db.menuItem.findMany({
        where: { id: { in: menuItemIds } },
        select: { id: true, categoryId: true },
      });
      for (const mi of mis) categoryByMenuItemId.set(mi.id, mi.categoryId);
    }

    const base = computeCashbackBase(
      { subtotal: order.subtotal, discount: order.discount, aiDiscount: order.aiDiscount },
      items,
      categoryByMenuItemId,
      cashback.excludedCategoryIds
    );
    const amount = computeCashbackAmount(base, cashback);
    if (amount < 1) return skip();
    const credited = await db.order.updateMany({
      where: { id: orderId, status: { not: "CANCELED" }, paymentStatus: "PAID", cashbackAmount: 0, cashbackPending: true },
      data: { cashbackAmount: amount, cashbackPending: false },
    });
    if (!credited.count) return null;
    const { balanceAfter } = await db.walletTransaction.findFirstOrThrow({ where: { orderId, type: "CASHBACK" } });
    // ---- پیامک اطلاع‌رسانی (قابل روشن/خاموش از تنظیمات کش‌بک) ----
    if (cashback.smsNotify) {
      const text = (cashback.smsTemplate || "")
        .replaceAll("{amount}", formatToman(amount).replace(" تومان", ""))
        .replaceAll("{balance}", formatToman(balanceAfter).replace(" تومان", ""))
        .replaceAll("{orderNumber}", order.orderNumber)
        .replaceAll("{restaurant}", general.restaurantName);
      const sms = await sendGenericSms(smsSettings, order.user.phone, text);
      if (!sms.success && !sms.devMode) console.warn("[cashback] SMS delivery failed");
    }
    return { amount, balance: balanceAfter };
  } catch {
    console.error("[cashback] processing failed; uncommitted credits remain pending");
    return null;
  }
}

// The order update and the balance debit are one atomic SQLite statement.
export async function spendWalletForOrder(userId: string, orderId: string, amount: number) {
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false };
  const changed = await db.order.updateMany({
    where: { id: orderId, userId, walletSpend: 0, verifyAuthority: null,
      status: { in: ["PENDING_PAYMENT","PAYMENT_FAILED"] }, paymentStatus: { in: ["PENDING","FAILED"] },
      user: { walletBalance: { gte: amount } }, total: { gte: amount } },
    data: { walletSpend: amount, walletHoldUntil: new Date(Date.now()+30*60_000),
      paymentStatus: "PENDING", status: "PENDING_PAYMENT", paymentError: null },
  });
  return { ok: changed.count === 1 };
}

export async function adminAdjustWallet(adminUsername: string, userId: string, signedAmount: number,
  requestId: string, note?: string) {
  const id = "admin:" + requestId;
  // Unique operation ID makes a browser retry safe, including after a lost response.
  await db.$executeRaw`
    INSERT INTO WalletTransaction(id,userId,type,amount,balanceAfter,adminUsername,note)
    SELECT ${id},id,'ADMIN_ADJUST',${signedAmount},walletBalance+${signedAmount},${adminUsername},${note?.trim() || null}
    FROM User WHERE id=${userId} AND walletBalance+${signedAmount} BETWEEN 0 AND 2147483647
    ON CONFLICT(id) DO NOTHING`;
  const row = await db.walletTransaction.findUnique({ where: { id } });
  if (!row || row.userId !== userId || row.adminUsername !== adminUsername || row.amount !== signedAmount ||
      row.note !== (note?.trim() || null)) {
    return { ok: false, balanceAfter: -1, error: "موجودی کافی نیست یا شناسهٔ عملیات تکراری است" };
  }
  return { ok: true, balanceAfter: row.balanceAfter };
}
