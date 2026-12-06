import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { ok, fail, requireUser } from "@/lib/api";
import { parseJalaliDate, isValidNationalId, toEnglishDigits } from "@/lib/fa";
import { isStudentCardKey } from "@/lib/uploads";
import { notifyAdmins } from "@/lib/notify";
import { z } from "zod";

// ============ Student verification (اشتراک دانشجویی) — customer side ============

const submissionSchema = z.object({
  firstName: z.string().trim().min(2, "نام را کامل وارد کنید").max(40),
  lastName: z.string().trim().min(2, "نام خانوادگی را کامل وارد کنید").max(50),
  nationalId: z.string().trim().min(10).max(10),
  birthDate: z.string().trim().min(8).max(12), // Jalali "1375/03/12"
  studentNumber: z.string().trim().min(3, "شماره دانشجویی را وارد کنید").max(20),
  // upload record id of the card image — a PRIVATE document; the server
  // re-verifies kind + ownership below before accepting it as evidence
  cardUploadId: z.string().trim().min(20, "تصویر کارت دانشجویی ارسال نشده است").max(40),
});

/** Shape returned to the client for the latest request row */
function requestShape(v: {
  id: string;
  firstName: string;
  lastName: string;
  nationalId: string;
  birthDate: string;
  studentNumber: string;
  cardImage: string;
  cardUploadId: string | null;
  status: string;
  rejectionReason: string | null;
  reviewedAt: Date | null;
  reviewedBy: string | null;
  createdAt: Date;
}) {
  return {
    id: v.id,
    firstName: v.firstName,
    lastName: v.lastName,
    nationalId: v.nationalId,
    birthDate: v.birthDate,
    studentNumber: v.studentNumber,
    cardImage: v.cardImage,
    cardUploadId: v.cardUploadId,
    status: v.status,
    rejectionReason: v.rejectionReason,
    reviewedAt: v.reviewedAt?.toISOString() ?? null,
    reviewedBy: v.reviewedBy,
    createdAt: v.createdAt.toISOString(),
  };
}

/** Resolve the private-route upload id for a (possibly pre-0010 legacy) row:
 *  legacy rows stored only the /f/ URL — find their Upload record by URL so
 *  the document stays viewable via /api/student-cards/{id}. */
async function resolveCardUploadId(row: {
  cardUploadId: string | null;
  cardImage: string;
  userId: string;
}): Promise<string | null> {
  if (row.cardUploadId) return row.cardUploadId;
  if (!row.cardImage) return null;
  const legacy = await db.upload.findFirst({
    where: { url: row.cardImage, uploadedBy: row.userId },
    select: { id: true, filename: true },
  });
  return legacy && isStudentCardKey(legacy.filename) ? legacy.id : null;
}

/** GET — current verification state for the logged-in user.
 *  status: NONE (never submitted) | PENDING | APPROVED | REJECTED */
export async function GET() {
  try {
    const user = await requireUser();
    if (!user) return fail("ابتدا وارد شوید", 401);

    const latest = await db.studentVerification.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    });

    // being a student is a property of the User row (the minted code), not of
    // the request — an approved student stays a student across later rows
    if (user.studentCode) {
      return ok({
        status: "APPROVED",
        studentCode: user.studentCode,
        request: latest ? requestShape(latest) : null,
      });
    }

    if (!latest) return ok({ status: "NONE", studentCode: null, request: null });

    return ok({
      status: latest.status,
      studentCode: null,
      request: requestShape({ ...latest, cardUploadId: await resolveCardUploadId(latest) }),
    });
  } catch (e) {
    console.error("student-verification GET error:", e);
    return fail("خطای داخلی سرور", 500);
  }
}

/** POST — submit a new verification request (creates a new history row). */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser();
    if (!user) return fail("ابتدا وارد شوید", 401);

    if (user.studentCode) {
      return fail("حساب شما قبلاً دانشجویی شده است — نیازی به ارسال مجدد نیست", 400);
    }

    const body = await req.json().catch(() => ({}));
    const parsed = submissionSchema.safeParse(body);
    if (!parsed.success) {
      return fail(parsed.error.issues[0]?.message ?? "داده ارسالی نامعتبر است");
    }
    const data = parsed.data;

    // field-level validation (Persian-aware)
    const nationalId = toEnglishDigits(data.nationalId).replace(/\D/g, "");
    if (!isValidNationalId(nationalId)) {
      return fail("کد ملی معتبر نیست — دقت کنید ۱۰ رقم و مطابق کارت ملی باشد");
    }
    const birth = toEnglishDigits(data.birthDate).replace(/[^\d]/g, "/");
    if (!parseJalaliDate(birth)) {
      return fail("تاریخ تولد شمسی معتبر نیست (مثال درست: ۱۳۷۵/۰۳/۱۲)");
    }
    const studentNumber = toEnglishDigits(data.studentNumber).replace(/[\s-]/g, "");
    if (!/^[0-9A-Za-z\u0600-\u06FF]{3,20}$/.test(studentNumber)) {
      return fail("شماره دانشجویی معتبر نیست");
    }

    // only one in-flight request per user
    const pending = await db.studentVerification.findFirst({
      where: { userId: user.id, status: "PENDING" },
      select: { id: true },
    });
    if (pending) {
      return fail("درخواست شما در حال بررسی کارشناس است — تا اعلام نتیجه صبر کنید", 409);
    }

    // the document must be an existing student-card upload of THIS user —
    // another user's file or a non-card upload (avatar, food image…) is
    // refused. Ownership is checked before the kind message so the endpoint
    // can't be used to probe other users' files.
    const upload = await db.upload.findUnique({ where: { id: data.cardUploadId } });
    if (!upload || upload.uploadedBy !== user.id) {
      return fail("تصویر کارت دانشجویی یافت نشد — دوباره از همین فرم آپلود کنید");
    }
    if (!isStudentCardKey(upload.filename)) {
      return fail("فایل ارسالی یک تصویر کارت دانشجویی نیست — تصویر کارت را از همین فرم آپلود کنید");
    }

    // normalize birth date to canonical "YYYY/MM/DD"
    const [jy, jm, jd] = birth.split("/").map(Number);
    const normalizedBirth = `${jy}/${String(jm).padStart(2, "0")}/${String(jd).padStart(2, "0")}`;

    const created = await db.studentVerification.create({
      data: {
        userId: user.id,
        firstName: data.firstName.trim(),
        lastName: data.lastName.trim(),
        nationalId,
        birthDate: normalizedBirth,
        studentNumber,
        cardImage: upload.url, // storage key — kept as the canonical audit reference
        cardUploadId: upload.id, // served privately via /api/student-cards/{id}
        status: "PENDING",
      },
    });

    // realtime toast for every open admin panel (fire-and-forget)
    await notifyAdmins("student:request", {
      userName: `${created.firstName} ${created.lastName}`.trim(),
      studentNumber: created.studentNumber,
    });

    return ok({
      status: "PENDING",
      request: requestShape(created),
      message: "درخواست شما ثبت شد و در انتظار بررسی کارشناس است",
    });
  } catch (e) {
    console.error("student-verification POST error:", e);
    return fail("خطای داخلی سرور", 500);
  }
}
