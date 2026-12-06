import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ok, fail, requireAdmin } from "@/lib/api";

// ============ Student verifications (اشتراک‌های دانشجویی) — admin side ============

export const dynamic = "force-dynamic";

/** GET — searchable, filterable feed of all verification requests.
 *  ?q=      free-text search: name, family, national ID, student number,
 *           phone, or the minted 8-digit student code
 *  ?status= PENDING | APPROVED | REJECTED | ALL (default ALL) */
export async function GET(req: NextRequest) {
  try {
    const session = await requireAdmin();
    if (!session) return fail("دسترسی غیرمجاز", 401);

    const url = new URL(req.url);
    const q = (url.searchParams.get("q") ?? "").trim();
    const status = url.searchParams.get("status") ?? "ALL";

    // search across the submitted metadata + the related user (incl. studentCode)
    const rawNeedle = q.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
    const needle = rawNeedle.toLowerCase();
    const where: Record<string, unknown> = {};
    if (status === "PENDING" || status === "APPROVED" || status === "REJECTED") {
      where.status = status;
    }
    if (needle) {
      // phone search: normalize to 98XXXXXXXXXX / 09XXXXXXXXX / 9XXXXXXXXX
      const phoneDigits = rawNeedle.replace(/\D/g, "");
      const phoneVariants: string[] = [];
      if (phoneDigits.length >= 4) {
        if (phoneDigits.startsWith("98")) phoneVariants.push(phoneDigits, `0${phoneDigits.slice(2)}`, phoneDigits.slice(2));
        else if (phoneDigits.startsWith("0")) phoneVariants.push(phoneDigits, `98${phoneDigits.slice(1)}`, phoneDigits.slice(1));
        else phoneVariants.push(phoneDigits, `0${phoneDigits}`, `98${phoneDigits}`);
      }
      where.OR = [
        { firstName: { contains: needle } },
        { lastName: { contains: needle } },
        { nationalId: { contains: rawNeedle } },
        { studentNumber: { contains: rawNeedle } },
        ...phoneVariants.map((p) => ({ user: { phone: { contains: p } } })),
        // search by the minted student code (on the User row)
        { user: { studentCode: { contains: rawNeedle } } },
        // also match the user's live profile name (may differ from the card)
        { user: { firstName: { contains: needle } } },
        { user: { lastName: { contains: needle } } },
      ];
    }

    const [rows, pendingCount, approvedCount, rejectedCount, studentsCount] = await Promise.all([
      db.studentVerification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 200,
        include: {
          user: {
            select: {
              id: true,
              phone: true,
              firstName: true,
              lastName: true,
              avatarUrl: true,
              studentCode: true,
              createdAt: true,
              status: true,
            },
          },
        },
      }),
      db.studentVerification.count({ where: { status: "PENDING" } }),
      db.studentVerification.count({ where: { status: "APPROVED" } }),
      db.studentVerification.count({ where: { status: "REJECTED" } }),
      db.user.count({ where: { studentCode: { not: null } } }),
    ]);

    // resolve pre-0010 legacy rows (cardUploadId NULL) via their stored /f/ URL
    // so every historical document stays viewable through the private route
    const legacyUrls = [
      ...new Set(rows.filter((r) => !r.cardUploadId && r.cardImage).map((r) => r.cardImage)),
    ];
    const legacyUploadIdByUrl = new Map<string, string>();
    if (legacyUrls.length) {
      const legacyRows = await db.upload.findMany({
        where: { url: { in: legacyUrls } },
        select: { id: true, url: true },
      });
      for (const u of legacyRows) legacyUploadIdByUrl.set(u.url, u.id);
    }

    return ok({
      requests: rows.map((v) => ({
        id: v.id,
        firstName: v.firstName,
        lastName: v.lastName,
        nationalId: v.nationalId,
        birthDate: v.birthDate,
        studentNumber: v.studentNumber,
        cardImage: v.cardImage,
        cardUploadId: v.cardUploadId ?? legacyUploadIdByUrl.get(v.cardImage) ?? null,
        status: v.status,
        rejectionReason: v.rejectionReason,
        reviewedAt: v.reviewedAt?.toISOString() ?? null,
        reviewedBy: v.reviewedBy,
        createdAt: v.createdAt.toISOString(),
        user: {
          id: v.user.id,
          phone: v.user.phone,
          firstName: v.user.firstName,
          lastName: v.user.lastName,
          avatarUrl: v.user.avatarUrl,
          studentCode: v.user.studentCode,
          createdAt: v.user.createdAt.toISOString(),
          status: v.user.status,
        },
      })),
      stats: {
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
        students: studentsCount,
        total: pendingCount + approvedCount + rejectedCount,
      },
    });
  } catch (e) {
    console.error("admin student-verifications GET error:", e);
    return fail("خطای داخلی سرور", 500);
  }
}
