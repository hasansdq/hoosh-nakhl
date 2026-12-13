import { db } from "@/lib/db";
import { ok, fail, requireUser } from "@/lib/api";
import { getSettings, type CashbackSettings } from "@/lib/settings";
import { walletTxLabel } from "@/lib/wallet";

// ============ GET /api/profile/wallet — کیف پول کاربر: موجودی + گردش + نرخ کش‌بک ============

export async function GET() {
  try {
    const user = await requireUser();
    if (!user) return fail("ابتدا وارد شوید", 401);

    const [fresh, cashback] = await Promise.all([
      db.user.findUnique({ where: { id: user.id }, select: { walletBalance: true } }),
      getSettings<CashbackSettings>("cashback"),
    ]);

    const excluded = cashback.enabled && cashback.excludedCategoryIds.length
      ? await db.category.findMany({ where: { id: { in: cashback.excludedCategoryIds } }, select: { name: true } }) : [];
    const held = await db.order.aggregate({ where: { userId: user.id, status: "PENDING_PAYMENT", paymentStatus: "PENDING", walletSpend: { gt: 0 } }, _sum: { walletSpend: true } });
    // ۵۰ تراکنش آخر + شماره سفارش مرتبط (در صورت وجود) برای پیگیری راحت
    const txs = await db.walletTransaction.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        type: true,
        amount: true,
        balanceAfter: true,
        orderId: true,
        note: true,
        createdAt: true,
      },
    });

    const orderIds = [...new Set(txs.map((t) => t.orderId).filter((x): x is string => !!x))];
    const orders =
      orderIds.length > 0
        ? await db.order.findMany({
            where: { id: { in: orderIds } },
            select: { id: true, orderNumber: true },
          })
        : [];
    const orderNumberById = new Map(orders.map((o) => [o.id, o.orderNumber]));

    return ok({
      balance: fresh?.walletBalance ?? 0,
      reserved: held._sum.walletSpend ?? 0,
      minimum: cashback.minOrderTotal,
      cap: cashback.maxPerOrder,
      excluded: excluded.map(c => c.name).join("، "),
      // نرخ فعال کش‌بک برای نمایش در کارت کیف پول («X٪ هر سفارش برمی‌گردد»)
      cashbackActive: cashback.enabled && cashback.percent > 0,
      cashbackPercent: cashback.percent,
      walletEnabled: cashback.walletEnabled,
      transactions: txs.map((t) => ({
        id: t.id,
        type: t.type,
        typeLabel: walletTxLabel(t.type),
        amount: t.amount,
        balanceAfter: t.balanceAfter,
        orderId: t.orderId,
        orderNumber: t.orderId ? orderNumberById.get(t.orderId) ?? null : null,
        note: t.type === "ADMIN_ADJUST" ? null : t.note,
        createdAt: t.createdAt.toISOString(),
      })),
    });
  } catch (e) {
    console.error("wallet route error:", e);
    return fail("خطای داخلی سرور", 500);
  }
}
