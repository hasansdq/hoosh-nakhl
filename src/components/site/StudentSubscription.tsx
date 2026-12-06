"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client-api";
import { useAppStore } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  GraduationCap,
  Loader2,
  Check,
  Upload,
  Clock3,
  XCircle,
  BadgeCheck,
  Copy,
  Sparkles,
  Ticket,
  ShieldCheck,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { toPersianDigits, toEnglishDigits, jalaliMonthName } from "@/lib/fa";

// ============ Student subscription (اشتراک دانشجویی) — customer panel ============

interface VerificationRequest {
  id: string;
  firstName: string;
  lastName: string;
  nationalId: string;
  birthDate: string;
  studentNumber: string;
  cardImage: string;
  /** private document pointer — served via /api/student-cards/{id} */
  cardUploadId: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  rejectionReason: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  createdAt: string;
}

interface VerificationState {
  status: "NONE" | "PENDING" | "APPROVED" | "REJECTED";
  studentCode: string | null;
  request: VerificationRequest | null;
}

const EMPTY_FORM = {
  firstName: "",
  lastName: "",
  nationalId: "",
  birthYear: "",
  birthMonth: "",
  birthDay: "",
  studentNumber: "",
  cardUploadId: "",
};

const JALALI_YEARS: number[] = [];
for (let y = 1390; y >= 1335; y--) JALALI_YEARS.push(y);
const JALALI_DAYS: number[] = [];
for (let d = 1; d <= 31; d++) JALALI_DAYS.push(d);

/** Parse a canonical Jalali "1375/03/12" string into select values */
function splitJalali(s: string): { y: string; m: string; d: string } {
  const [y = "", m = "", d = ""] = s.split("/");
  return { y, m: m ? String(Number(m)) : "", d: d ? String(Number(d)) : "" };
}

export function StudentSubscription() {
  const user = useAppStore((s) => s.user);
  const refreshUser = useAppStore((s) => s.refreshUser);

  const [state, setState] = useState<VerificationState | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    const res = await api<VerificationState>("/api/profile/student-verification");
    if (res.success) {
      setState({
        status: res.status,
        studentCode: res.studentCode ?? null,
        request: res.request ?? null,
      });
      // the admin approved since our last visit — pull the minted code into
      // the user store so the profile header badge updates too
      if (res.status === "APPROVED" && res.studentCode && res.studentCode !== user?.studentCode) {
        void refreshUser();
      }
    } else {
      setState({ status: "NONE", studentCode: null, request: null });
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async data fetch on mount
    void load();
  }, []);

  // open the (re-)apply form — prefills from a rejected request so the
  // customer only fixes what the reviewer pointed out
  const openForm = () => {
    if (state?.status === "REJECTED" && state.request) {
      const { y, m, d } = splitJalali(state.request.birthDate);
      setForm({
        firstName: state.request.firstName,
        lastName: state.request.lastName,
        nationalId: state.request.nationalId,
        birthYear: y,
        birthMonth: m,
        birthDay: d,
        studentNumber: state.request.studentNumber,
        // legacy rows may have no resolvable upload — the customer then simply re-uploads
        cardUploadId: state.request.cardUploadId ?? "",
      });
    } else if (state?.status !== "REJECTED" && !form.firstName && user?.firstName) {
      // sensible defaults from the live profile (first apply only)
      setForm((f) => ({
        ...f,
        firstName: user.firstName ?? "",
        lastName: user.lastName ?? "",
        nationalId: user.nationalId ?? "",
      }));
    }
    setShowForm(true);
  };

  const uploadCard = async (file: File) => {
    setUploading(true);
    const fd = new FormData();
    fd.append("file", file);
    try {
      // the upload is a private document — only its record id comes back; the
      // preview itself streams from /api/student-cards/{id} (owner-only)
      const res = await api<{ uploadId?: string }>("/api/profile/student-card", { formData: fd });
      if (res.success && res.uploadId) {
        setForm((f) => ({ ...f, cardUploadId: res.uploadId as string }));
        toast.success("تصویر کارت دانشجویی آپلود شد ✓");
      } else {
        toast.error(res.error ?? "خطا در آپلود تصویر");
      }
    } catch {
      toast.error("خطا در آپلود فایل");
    }
    setUploading(false);
  };

  const submit = async () => {
    if (uploading || submitting) return;
    if (!form.cardUploadId) {
      toast.error("تصویر کارت دانشجویی را آپلود کنید");
      return;
    }
    const birthDate = `${form.birthYear}/${String(form.birthMonth).padStart(2, "0")}/${String(form.birthDay).padStart(2, "0")}`;
    setSubmitting(true);
    const res = await api<{ status?: string; message?: string }>("/api/profile/student-verification", {
      method: "POST",
      body: {
        firstName: form.firstName,
        lastName: form.lastName,
        nationalId: toEnglishDigits(form.nationalId).replace(/\D/g, ""),
        birthDate,
        studentNumber: form.studentNumber,
        cardUploadId: form.cardUploadId,
      },
    });
    setSubmitting(false);
    if (!res.success) {
      toast.error(res.error ?? "ارسال ناموفق بود");
      return;
    }
    toast.success("درخواست شما ثبت شد و در انتظار بررسی کارشناس است 🎓");
    setShowForm(false);
    await load();
  };

  const copyCode = (code: string) => {
    navigator.clipboard.writeText(code).then(
      () => toast.success("کد اشتراک کپی شد 📋"),
      () => toast.error("کپی ناموفق بود")
    );
  };

  if (!state) {
    return (
      <Card className="mb-6 rounded-2xl">
        <CardContent className="space-y-3 p-6">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-4 w-80" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </CardContent>
      </Card>
    );
  }

  // ---------- APPROVED: the minted subscription code ----------
  if (state.status === "APPROVED" && user?.studentCode) {
    return (
      <Card className="mb-6 overflow-hidden rounded-2xl border-emerald-500/30 bg-gradient-to-b from-emerald-500/5 to-transparent p-0">
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
            <GraduationCap className="h-5 w-5 text-emerald-600" />
            اشتراک دانشجویی
            <Badge className="gap-1 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <BadgeCheck className="h-3.5 w-3.5" />
              تایید شده
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm leading-6 text-muted-foreground">
            حساب شما به <b className="text-foreground">حساب دانشجویی</b> تبدیل شده است. با این کد
            اشتراک، از همهٔ تخفیف‌های ویژهٔ دانشجویی نخل استفاده کنید:
          </p>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-dashed border-emerald-500/40 bg-emerald-500/5 p-4">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-bold text-muted-foreground">کد اشتراک دانشجویی شما</span>
              <span className="font-mono text-3xl font-black tracking-[0.35em] text-emerald-700 dark:text-emerald-300" dir="ltr">
                {toPersianDigits(user.studentCode)}
              </span>
            </div>
            <Button
              variant="outline"
              onClick={() => copyCode(user.studentCode as string)}
              className="rounded-xl gap-1.5 font-bold"
            >
              <Copy className="h-4 w-4" />
              کپی کد
            </Button>
          </div>
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            این کد منحصربه‌فرد و غیرقابل ویرایش است — برای اعمال تخفیف‌های دانشجویی، به آن نیازی
            نیست؛ کد تخفیف ویژه دانشجویان را جداگانه در سبد خرید وارد کنید.
          </p>
        </CardContent>
      </Card>
    );
  }

  // ---------- PENDING: waiting for expert review ----------
  if (state.status === "PENDING") {
    return (
      <Card className="mb-6 rounded-2xl">
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
            <GraduationCap className="h-5 w-5 text-primary" />
            اشتراک دانشجویی
            <Badge className="gap-1 bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <Clock3 className="h-3.5 w-3.5" />
              در انتظار بررسی کارشناس
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5">
            <Loader2 className="mt-0.5 h-4.5 w-4.5 shrink-0 animate-spin text-amber-600" />
            <p className="text-sm leading-6">
              درخواست احراز هویت دانشجویی شما ثبت شده است و کارشناسان ما آن را بررسی می‌کنند. نتیجه از
              همین بخش و پیامک اطلاع‌رسانی خواهد شد. معمولاً بررسی در کمتر از <b>۲۴ ساعت</b> انجام
              می‌شود.
            </p>
          </div>
          {state.request && (
            <>
              <Separator />
              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                <SummaryItem label="نام و نام خانوادگی" value={`${state.request.firstName} ${state.request.lastName}`} />
                <SummaryItem label="شماره دانشجویی" value={toPersianDigits(state.request.studentNumber)} />
                <SummaryItem label="تاریخ تولد" value={toPersianDigits(state.request.birthDate)} />
              </div>
            </>
          )}
        </CardContent>
      </Card>
    );
  }

  // ---------- REJECTED: show the reason + re-apply form ----------
  const rejectedReason = state.status === "REJECTED" ? state.request?.rejectionReason : null;

  return (
    <Card className="mb-6 rounded-2xl">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
          <GraduationCap className="h-5 w-5 text-primary" />
          اشتراک دانشجویی
          {state.status === "REJECTED" && (
            <Badge variant="destructive" className="gap-1">
              <XCircle className="h-3.5 w-3.5" />
              درخواست رد شد
            </Badge>
          )}
        </CardTitle>
        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Sparkles className="h-3.5 w-3.5 text-gold" />
          دانشجوی هستید؟ احراز هویت کنید و از تخفیف‌های ویژهٔ دانشجویی بهره‌مند شوید
        </p>
      </CardHeader>
      <CardContent>
        {state.status === "REJECTED" && rejectedReason && (
          <div className="mb-4 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3.5">
            <XCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-destructive" />
            <div className="min-w-0">
              <p className="text-sm font-bold">درخواست شما رد شد</p>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                <b className="text-foreground">علت کارشناس: </b>
                {rejectedReason}
              </p>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                می‌توانید با اصلاح موارد اعلام‌شده، دوباره درخواست دهید.
              </p>
            </div>
          </div>
        )}

        {!showForm ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border-2 border-dashed border-muted-foreground/20 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600">
                <Ticket className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-bold">تخفیف‌های ویژهٔ دانشجویی 🎓</p>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  با ارسال مدارک و تایید کارشناس، کد اشتراک دانشجویی دریافت می‌کنید و کدهای تخفیف
                  «ویژهٔ دانشجویان» برای شما فعال می‌شوند.
                </p>
              </div>
            </div>
            <Button onClick={openForm} className="shrink-0 rounded-xl font-bold">
              {state.status === "REJECTED" ? (
                <>
                  <RotateCcw className="ml-1.5 h-4 w-4" />
                  ارسال درخواست مجدد
                </>
              ) : (
                <>
                  <GraduationCap className="ml-1.5 h-4 w-4" />
                  شروع احراز هویت
                </>
              )}
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="stv-first-name">نام (مطابق کارت دانشجویی)</Label>
                <Input
                  id="stv-first-name"
                  value={form.firstName}
                  onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                  className="rounded-xl"
                  placeholder="مثلاً زهرا"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="stv-last-name">نام خانوادگی</Label>
                <Input
                  id="stv-last-name"
                  value={form.lastName}
                  onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                  className="rounded-xl"
                  placeholder="مثلاً کریمی"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="stv-national-id">کد ملی</Label>
                <Input
                  id="stv-national-id"
                  dir="ltr"
                  inputMode="numeric"
                  value={form.nationalId}
                  onChange={(e) =>
                    setForm({ ...form, nationalId: e.target.value.replace(/[^\d۰-۹]/g, "").slice(0, 10) })
                  }
                  className="rounded-xl"
                  placeholder="۱۰ رقم"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="stv-student-number">شماره دانشجویی</Label>
                <Input
                  id="stv-student-number"
                  dir="ltr"
                  value={form.studentNumber}
                  onChange={(e) => setForm({ ...form, studentNumber: e.target.value.slice(0, 20) })}
                  className="rounded-xl"
                  placeholder="مثلاً 401123456"
                />
              </div>
            </div>

            {/* Jalali birth date — three selects so an invalid date can never be typed */}
            <div className="space-y-1.5">
              <Label>تاریخ تولد (شمسی)</Label>
              <div className="grid grid-cols-3 gap-2">
                <Select dir="rtl" value={form.birthYear} onValueChange={(v) => setForm({ ...form, birthYear: v })}>
                  <SelectTrigger className="w-full rounded-xl" aria-label="سال تولد">
                    <SelectValue placeholder="سال" />
                  </SelectTrigger>
                  <SelectContent className="max-h-64">
                    {JALALI_YEARS.map((y) => (
                      <SelectItem key={y} value={String(y)}>
                        {toPersianDigits(y)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select dir="rtl" value={form.birthMonth} onValueChange={(v) => setForm({ ...form, birthMonth: v })}>
                  <SelectTrigger className="w-full rounded-xl" aria-label="ماه تولد">
                    <SelectValue placeholder="ماه" />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {jalaliMonthName(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select dir="rtl" value={form.birthDay} onValueChange={(v) => setForm({ ...form, birthDay: v })}>
                  <SelectTrigger className="w-full rounded-xl" aria-label="روز تولد">
                    <SelectValue placeholder="روز" />
                  </SelectTrigger>
                  <SelectContent className="max-h-64">
                    {JALALI_DAYS.map((d) => (
                      <SelectItem key={d} value={String(d)}>
                        {toPersianDigits(d)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* student card image */}
            <div className="space-y-1.5">
              <Label>تصویر کارت دانشجویی</Label>
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative h-20 w-32 overflow-hidden rounded-xl border-2 border-dashed border-muted-foreground/25 bg-muted/30">
                  {form.cardUploadId ? (
                    <img
                      src={`/api/student-cards/${form.cardUploadId}`}
                      alt="پیش‌نمایش کارت دانشجویی"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-muted-foreground/50">
                      <GraduationCap className="h-7 w-7" />
                    </div>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                  className="rounded-xl font-bold"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="ml-1.5 h-4 w-4 animate-spin" /> در حال آپلود...
                    </>
                  ) : (
                    <>
                      <Upload className="ml-1.5 h-4 w-4" />
                      {form.cardUploadId ? "تغییر تصویر" : "انتخاب تصویر"}
                    </>
                  )}
                </Button>
                <span className="text-[11px] text-muted-foreground">JPG / PNG / WebP — حداکثر ۵ مگابایت</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadCard(f);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>

            <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-[11px] leading-5 text-muted-foreground">
              <ShieldCheck className="ml-1 inline h-3.5 w-3.5 text-primary" />
              اطلاعات و تصویر کارت شما فقط برای احراز هویت توسط کارشناسان رستوران بررسی می‌شود و در
              جای دیگری نمایش داده نمی‌شود.
            </div>

            <div className="flex gap-2">
              <Button onClick={submit} disabled={submitting || uploading} className="rounded-xl font-bold">
                {submitting ? (
                  <>
                    <Loader2 className="ml-2 h-4 w-4 animate-spin" /> در حال ارسال...
                  </>
                ) : (
                  <>
                    <Check className="ml-2 h-4 w-4" /> ارسال برای تایید
                  </>
                )}
              </Button>
              <Button variant="outline" onClick={() => setShowForm(false)} className="rounded-xl" disabled={submitting}>
                انصراف
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-muted/30 px-3 py-2.5">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate text-sm font-bold">{value}</div>
    </div>
  );
}
