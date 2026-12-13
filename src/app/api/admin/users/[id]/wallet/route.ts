import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ok, fail, requireAdmin, logAudit } from "@/lib/api";
import { getClientIp } from "@/lib/auth";
import { adminAdjustWallet } from "@/lib/wallet";
import { z } from "zod";

// ============ POST /api/admin/users/[id]/wallet — تنظیم دستی موجودی کیف پول ============
//
// مبلغ علامت‌دار است: مثبت = شارژ هدیه، منفی = کسر (با گارد موجودی — منفی
// شدن کیف پول ممکن نیست). هر تغییر دقیقاً یک ردیف ADMIN_ADJUST در دفتر
// تراکنش‌ها می‌سازد (با نام مدیر و یادداشت) و در AuditLog ثبت می‌شود.

const adjustSchema = z.object({
  requestId: z.string().uuid(),
  amount: z
    .number()
    .int("مبلغ باید عدد صحیح تومان باشد")
    .refine((v) => v !== 0, "مبلغ نمی‌تواند صفر باشد")
    .refine((v) => Math.abs(v) <= 100_000_000, "مبلغ خارج از محدودهٔ مجاز است"),
  note: z.string().max(300).optional(),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    if (!session) return fail("دسترسی غیرمجاز", 401);

    const { id } = await ctx.params;
    const user = await db.user.findUnique({ where: { id }, select: { id: true, phone: true, firstName: true, lastName: true } });
    if (!user) return fail("کاربر یافت نشد", 404);

    const body = await req.json().catch(() => ({}));
    const parsed = adjustSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "داده نامعتبر");

    const result = await adminAdjustWallet(session.admin.username, id, parsed.data.amount, parsed.data.requestId, parsed.data.note);
    if (!result.ok) return fail(result.error ?? "تنظیم موجودی ناموفق بود", 400);

    await logAudit(session.admin.username, "WALLET_ADJUSTED", {
      entity: "user",
      entityId: id,
      detail: {
        amount: parsed.data.amount,
        balanceAfter: result.balanceAfter,
        note: parsed.data.note ?? null,
        user: `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || user.phone,
      },
      ip: getClientIp(req),
    });

    return ok({
      message:
        parsed.data.amount > 0
          ? `موجودی کیف پول کاربر شارژ شد — موجودی جدید: ${result.balanceAfter.toLocaleString("fa-IR")} تومان`
          : `موجودی کیف پول کاربر کسر شد — موجودی جدید: ${result.balanceAfter.toLocaleString("fa-IR")} تومان`,
      balance: result.balanceAfter,
    });
  } catch (e) {
    console.error("admin wallet adjust error:", e);
    return fail("خطای داخلی سرور", 500);
  }
}
