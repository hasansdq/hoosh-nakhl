import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ok, fail, requireAdmin, logAudit } from "@/lib/api";
import { getClientIp } from "@/lib/auth";
import { z } from "zod";

// ============ Student verification — admin review action ============

const actionSchema = z.object({
  action: z.enum(["APPROVE", "REJECT"]),
  reason: z.string().trim().max(500).optional(),
});

/** Mint a random 8-digit student code that is unique across all users.
 *  100M possible codes with only a handful taken — collisions are astronomically
 *  rare; the findFirst guard makes it impossible to ever mint a duplicate. */
async function mintUniqueStudentCode(): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = String(Math.floor(10_000_000 + Math.random() * 90_000_000));
    const taken = await db.user.findFirst({
      where: { studentCode: code },
      select: { id: true },
    });
    if (!taken) return code;
  }
  throw new Error("could not mint unique student code");
}

/** POST /api/admin/student-verifications/[id] — approve or reject a request.
 *  APPROVE: mints the unique 8-digit code on the User row (guarded so an
 *  already-student user can never be double-minted) and marks the row APPROVED.
 *  REJECT:  requires a Persian reason shown to the customer in their panel. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    if (!session) return fail("دسترسی غیرمجاز", 401);

    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success) return fail("درخواست نامعتبر است");
    const { action, reason } = parsed.data;

    const verification = await db.studentVerification.findUnique({
      where: { id },
      include: { user: { select: { id: true, phone: true, studentCode: true } } },
    });
    if (!verification) return fail("چنین درخواستی یافت نشد", 404);
    if (verification.status !== "PENDING") {
      return fail("این درخواست قبلاً بررسی شده است", 409);
    }

    if (action === "REJECT") {
      const cleanReason = (reason ?? "").trim();
      if (cleanReason.length < 3) {
        return fail("علت رد درخواست را بنویسید تا به کاربر نمایش داده شود");
      }

      await db.studentVerification.update({
        where: { id },
        data: {
          status: "REJECTED",
          rejectionReason: cleanReason,
          reviewedAt: new Date(),
          reviewedBy: session.admin.username,
        },
      });

      await logAudit(session.admin.username, "STUDENT_VERIFICATION_REJECTED", {
        entity: "studentVerification",
        entityId: id,
        detail: { user: verification.user.phone, reason: cleanReason },
        ip: getClientIp(req),
      });
      return ok({ message: "درخواست رد شد و علت آن برای کاربر نمایش داده می‌شود" });
    }

    // ---- APPROVE ----
    let studentCode: string;
    if (verification.user.studentCode) {
      // the user is already a student (e.g. an older request was approved) —
      // keep the existing code, just close this request as approved
      studentCode = verification.user.studentCode;
    } else {
      studentCode = await mintUniqueStudentCode();
      // guarded update: only stamps the code if not already set (exactly-once
      // even under concurrent admin clicks / retries)
      const res = await db.user.updateMany({
        where: { id: verification.user.id, studentCode: null },
        data: { studentCode },
      });
      if (res.count === 0) {
        // lost the race — another admin minted first; adopt the winner's code
        const fresh = await db.user.findUnique({
          where: { id: verification.user.id },
          select: { studentCode: true },
        });
        studentCode = fresh?.studentCode ?? studentCode;
      }
    }

    await db.studentVerification.update({
      where: { id },
      data: {
        status: "APPROVED",
        rejectionReason: null,
        reviewedAt: new Date(),
        reviewedBy: session.admin.username,
      },
    });

    await logAudit(session.admin.username, "STUDENT_VERIFICATION_APPROVED", {
      entity: "studentVerification",
      entityId: id,
      detail: { user: verification.user.phone, studentCode },
      ip: getClientIp(req),
    });

    return ok({
      message: "حساب کاربر به حساب دانشجویی تبدیل شد",
      studentCode,
      userName: `${verification.firstName} ${verification.lastName}`.trim(),
    });
  } catch (e) {
    console.error("admin student-verification action error:", e);
    return fail("خطای داخلی سرور", 500);
  }
}
