-- 0009: Student subscription (اشتراک دانشجویی) — verification requests + student codes + student-only coupons.
-- ---------------------------------------------------------------------------
-- Rationale (owner directive): users prove their student status by submitting
-- a form (first/last name, national ID, Jalali birth date, student number and
-- a student-card image). Admins approve/reject from a dedicated panel section;
-- approval mints a unique 8-digit subscription code on the User row which is
-- shown read-only in the customer profile and powers student-only coupons.
--
-- Safety: purely additive — one new table + two nullable/default columns,
-- no table rebuild, no data loss. Existing users keep NULL studentCode
-- (= not a student); existing coupons keep studentOnly=false (= usable by
-- everyone, exactly as before).
--
-- Every submission creates a NEW row so the admin sees the full request
-- history (submit → reject → resubmit). "Is student" is derived from
-- User.studentCode, NOT from the request status, so a later rejection can
-- never accidentally demote an already-approved student.
--
-- Applies identically on Cloudflare D1 (wrangler d1 migrations apply)
-- and Docker/VPS (docker/migrate.mjs — forward-only, transactional).

CREATE TABLE "StudentVerification" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "userId" TEXT NOT NULL,
 "firstName" TEXT NOT NULL,
 "lastName" TEXT NOT NULL,
 "nationalId" TEXT NOT NULL,
 "birthDate" TEXT NOT NULL,
 "studentNumber" TEXT NOT NULL,
 "cardImage" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'PENDING',
 "rejectionReason" TEXT,
 "reviewedAt" DATETIME,
 "reviewedBy" TEXT,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" DATETIME NOT NULL,
 CONSTRAINT "StudentVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "StudentVerification_status_createdAt_idx" ON "StudentVerification"("status","createdAt");
CREATE INDEX "StudentVerification_userId_createdAt_idx" ON "StudentVerification"("userId","createdAt");

ALTER TABLE "User" ADD COLUMN "studentCode" TEXT;
CREATE UNIQUE INDEX "User_studentCode_key" ON "User"("studentCode");

ALTER TABLE "Coupon" ADD COLUMN "studentOnly" BOOLEAN NOT NULL DEFAULT false;
