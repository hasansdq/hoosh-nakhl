import { db } from "@/lib/db";
import { getUserSession, getAdminSession } from "@/lib/auth";
import { getStoredObject, isStudentCardKey } from "@/lib/uploads";

/**
 * GET /api/student-cards/<uploadId> — private student-card image stream.
 * -----------------------------------------------------------------------
 * Student-card uploads are identity documents, so they are NEVER served
 * from the public /f route (its key allow-list deliberately excludes the
 * "student-card" kind — a /f/student-card-... URL always 404s by design).
 *
 * Access contract, checked in this exact order:
 *  1. load the Upload record FIRST — storage is never touched before the
 *     record, its kind and the caller's authorization are all confirmed;
 *  2. the file must be a student-card upload (kind check on the key);
 *  3. the caller must be the file's owner (user session whose id matches
 *     `uploadedBy`) or an authenticated admin (document reviewer).
 *
 * Everyone else — guests, other users, non-card files — gets an
 * indistinguishable 404, so the route cannot be used to probe which
 * upload IDs exist or what they contain.
 *
 * Responses carry `Cache-Control: private, no-store`: the document must
 * never land in shared/browser caches or on a CDN edge.
 */

export const dynamic = "force-dynamic";

/** Uniform, cache-negative 404 — identical for missing / wrong-kind / forbidden. */
function notFound(): Response {
  return new Response("not found", {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ uploadId: string }> },
): Promise<Response> {
  try {
    const { uploadId } = await params;
    if (!uploadId || uploadId.length > 64) return notFound();

    // 1) upload record first — never touch storage before authorization
    let record: { id: string; filename: string; mimeType: string; uploadedBy: string | null } | null =
      null;
    try {
      record = await db.upload.findUnique({
        where: { id: uploadId },
        select: { id: true, filename: true, mimeType: true, uploadedBy: true },
      });
    } catch {
      record = null;
    }
    if (!record || !isStudentCardKey(record.filename)) return notFound();

    // 2) authorization — the file's owner, or an authenticated admin
    //    (the reviewer role with document access)
    const [userSession, adminSession] = await Promise.all([
      getUserSession(),
      getAdminSession(),
    ]);
    const isOwner = !!userSession && record.uploadedBy === userSession.user.id;
    if (!isOwner && !adminSession) return notFound();

    // 3) stream the document with private, non-cacheable headers
    const object = await getStoredObject(record.filename);
    if (!object) return notFound();

    const headers = new Headers({
      "Content-Type": record.mimeType || object.contentType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (typeof object.size === "number") {
      headers.set("Content-Length", String(object.size));
    }

    return new Response(object.body as BodyInit, { status: 200, headers });
  } catch (e) {
    console.error("student-card GET error:", e);
    return new Response("error", {
      status: 500,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
}
