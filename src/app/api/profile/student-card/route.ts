import { NextRequest } from "next/server";
import { ok, fail, requireUser } from "@/lib/api";
import { saveImageUpload } from "@/lib/uploads";

/** POST — student-card upload for the student verification form (multipart/form-data).
 *  Returns { uploadId } — the card is a private identity document served only
 *  to the owner/reviewers via GET /api/student-cards/{uploadId}, so no public
 *  /f URL is ever returned (the /f route rejects the student-card kind). */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser();
    if (!user) return fail("ابتدا وارد شوید", 401);

    // an already-approved student has no business uploading more cards
    if (user.studentCode) {
      return fail("حساب شما قبلاً دانشجویی شده است — نیازی به ارسال مجدد نیست", 400);
    }

    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return fail("فایل تصویر ارسال نشده است");

    const result = await saveImageUpload(file, { kind: "student-card", uploadedBy: user.id });
    if (!result.success || !result.uploadId) return fail(result.error ?? "خطا در آپلود");

    return ok({ uploadId: result.uploadId, size: result.size });
  } catch (e) {
    console.error("student-card upload error:", e);
    return fail("خطای داخلی سرور", 500);
  }
}

