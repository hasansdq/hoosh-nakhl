"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client-api";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toPersianDigits, formatPhone, formatJalali, timeAgo } from "@/lib/fa";
import { toast } from "sonner";
import {
  GraduationCap,
  Search,
  Clock3,
  BadgeCheck,
  XCircle,
  Check,
  Loader2,
  Copy,
  IdCard,
  Calendar,
  Hash,
  UserRound,
  ShieldCheck,
  RefreshCw,
  ImageIcon,
} from "lucide-react";

// ============ Student subscriptions (اشتراک‌های دانشجویی) — admin ============

interface VerificationRow {
  id: string;
  firstName: string;
  lastName: string;
  nationalId: string;
  birthDate: string;
  studentNumber: string;
  /** private document pointer — preview streams from /api/student-cards/{id} */
  cardUploadId: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  rejectionReason: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  createdAt: string;
  user: {
    id: string;
    phone: string;
    firstName: string | null;
    lastName: string | null;
    avatarUrl: string | null;
    studentCode: string | null;
    createdAt: string;
    status: string;
  };
}

interface FeedResponse {
  requests: VerificationRow[];
  stats: { pending: number; approved: number; rejected: number; students: number; total: number };
}

const STATUS_TABS = [
  { value: "ALL", label: "همه" },
  { value: "PENDING", label: "در انتظار بررسی" },
  { value: "APPROVED", label: "تایید شده" },
  { value: "REJECTED", label: "رد شده" },
] as const;

function statusBadge(s: VerificationRow["status"]) {
  if (s === "PENDING") {
    return (
      <Badge className="gap-1 bg-amber-500/15 text-amber-600 hover:bg-amber-500/15 dark:text-amber-400">
        <Clock3 className="h-3.5 w-3.5" />
        در انتظار بررسی کارشناس
      </Badge>
    );
  }
  if (s === "APPROVED") {
    return (
      <Badge className="gap-1 bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/15 dark:text-emerald-400">
        <BadgeCheck className="h-3.5 w-3.5" />
        تایید شده — حساب دانشجویی
      </Badge>
    );
  }
  return (
    <Badge variant="destructive" className="gap-1">
      <XCircle className="h-3.5 w-3.5" />
      رد شده
    </Badge>
  );
}

export function StudentVerificationsManager({ initialFilter }: { initialFilter?: string }) {
  const [feed, setFeed] = useState<FeedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<string>("ALL");
  const [busyId, setBusyId] = useState<string | null>(null);

  // reject dialog state
  const [rejectTarget, setRejectTarget] = useState<VerificationRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejecting, setRejecting] = useState(false);

  // approve confirm state
  const [approveTarget, setApproveTarget] = useState<VerificationRow | null>(null);

  // card image preview
  const [previewImage, setPreviewImage] = useState<{ url: string; name: string } | null>(null);

  const load = async (q = query, s = status) => {
    setLoading(true);
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (s && s !== "ALL") params.set("status", s);
    const res = await api<FeedResponse>(`/api/admin/student-verifications${params.size ? `?${params}` : ""}`);
    if (res.success) {
      setFeed({ requests: res.requests ?? [], stats: res.stats });
    }
    setLoading(false);
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async data fetch on mount
    load("", "ALL");
  }, []);

  // debounce search
  useEffect(() => {
    if (loading && !feed) return; // skip the initial mount (already loading)
    const t = setTimeout(() => {
      load(query, status);
    }, 350);
    return () => clearTimeout(t);
  }, [query, status]);

  const approve = async (row: VerificationRow) => {
    setBusyId(row.id);
    const res = await api<{ studentCode?: string; userName?: string }>(
      `/api/admin/student-verifications/${row.id}`,
      { method: "POST", body: { action: "APPROVE" } }
    );
    setBusyId(null);
    setApproveTarget(null);
    if (!res.success) return toast.error(res.error ?? "تایید ناموفق بود");
    toast.success(`حساب ${res.userName ?? "کاربر"} به حساب دانشجویی تبدیل شد 🎓`, {
      description: res.studentCode ? `کد اشتراک صادرشده: ${toPersianDigits(res.studentCode)}` : undefined,
    });
    load(query, status);
  };

  const reject = async () => {
    if (!rejectTarget) return;
    if (rejectReason.trim().length < 3) return toast.error("علت رد درخواست را بنویسید");
    setRejecting(true);
    setBusyId(rejectTarget.id);
    const res = await api(`/api/admin/student-verifications/${rejectTarget.id}`, {
      method: "POST",
      body: { action: "REJECT", reason: rejectReason.trim() },
    });
    setRejecting(false);
    setBusyId(null);
    if (!res.success) {
      toast.error(res.error ?? "رد ناموفق بود");
      return;
    }
    toast.success("درخواست رد شد و علت آن به کاربر نمایش داده می‌شود");
    setRejectTarget(null);
    setRejectReason("");
    load(query, status);
  };

  const copyCode = (code: string) => {
    navigator.clipboard.writeText(code).then(
      () => toast.success(`کد «${toPersianDigits(code)}» کپی شد 📋`),
      () => toast.error("کپی ناموفق بود")
    );
  };

  const stats = feed?.stats;
  const rows = feed?.requests ?? [];

  return (
    <div className="space-y-4">
      {/* header + search */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-black">
            <GraduationCap className="h-6 w-6 text-primary" />
            اشتراک‌های دانشجویی
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {loading && !feed
              ? "در حال بارگذاری..."
              : stats
                ? `${toPersianDigits(stats.total)} درخواست — ${toPersianDigits(stats.students)} حساب دانشجویی فعال`
                : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => load(query, status)} className="rounded-xl" aria-label="بروزرسانی">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {/* stat cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          title="در انتظار بررسی"
          value={stats?.pending ?? 0}
          icon={<Clock3 className="h-4.5 w-4.5 text-amber-600" />}
          tone="amber"
        />
        <StatCard
          title="درخواست تایید شده"
          value={stats?.approved ?? 0}
          icon={<BadgeCheck className="h-4.5 w-4.5 text-emerald-600" />}
          tone="emerald"
        />
        <StatCard
          title="درخواست رد شده"
          value={stats?.rejected ?? 0}
          icon={<XCircle className="h-4.5 w-4.5 text-destructive" />}
          tone="destructive"
        />
        <StatCard
          title="حساب دانشجویی فعال"
          value={stats?.students ?? 0}
          icon={<GraduationCap className="h-4.5 w-4.5 text-primary" />}
          tone="primary"
        />
      </div>

      {/* filter tabs + search */}
      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={status} onValueChange={setStatus} dir="rtl">
          <TabsList className="rounded-xl">
            {STATUS_TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="rounded-lg text-xs font-bold">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative min-w-0 flex-1 sm:max-w-md">
          <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="جستجو: نام، کد ملی، شماره دانشجویی، موبایل، کد اشتراک ۸ رقمی..."
            className="rounded-xl pr-9 text-xs"
            aria-label="جستجو در اشتراک‌های دانشجویی"
          />
        </div>
      </div>

      {/* list */}
      {loading && !feed ? (
        <div className="space-y-2">
          {[...Array(3)].map((_, i) => (
            <Skeleton key={i} className="h-44 rounded-2xl" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <Card className="border-dashed p-12 text-center">
          <GraduationCap className="mx-auto h-12 w-12 text-muted-foreground/40" />
          <p className="mt-3 font-bold">
            {query || status !== "ALL" ? "موردی مطابق جستجو یافت نشد" : "هنوز درخواست احراز هویت دانشجویی ثبت نشده"}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {query || status !== "ALL"
              ? "عبارت دیگری را جستجو کنید یا فیلتر را بردارید"
              : "وقتی مشتری‌ها از بخش «اشتراک دانشجویی» در پروفایل درخواست بدهند، اینجا نمایش داده می‌شود"}
          </p>
        </Card>
      ) : (
        <div className="space-y-2.5">
          {rows.map((row) => (
            <Card key={row.id} className="rounded-2xl p-4">
              {/* header: user + status + actions */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar className="h-11 w-11 border bg-card">
                    {row.user.avatarUrl ? <AvatarImage src={row.user.avatarUrl} alt="آواتار" /> : null}
                    <AvatarFallback className="bg-primary/10 text-sm font-black text-primary">
                      {row.firstName[0] ?? "؟"}
                      {row.lastName[0] ?? ""}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-black">
                        {row.firstName} {row.lastName}
                      </span>
                      {statusBadge(row.status)}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span dir="ltr">{formatPhone(row.user.phone)}</span>
                      <span>•</span>
                      <span>عضویت: {formatJalali(row.user.createdAt)}</span>
                      <span>•</span>
                      <span>ارسال: {timeAgo(row.createdAt)}</span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {row.status === "PENDING" ? (
                    <>
                      <Button
                        size="sm"
                        onClick={() => setApproveTarget(row)}
                        disabled={busyId === row.id}
                        className="rounded-xl bg-emerald-600 font-bold text-white hover:bg-emerald-700"
                      >
                        {busyId === row.id ? (
                          <Loader2 className="ml-1 h-4 w-4 animate-spin" />
                        ) : (
                          <Check className="ml-1 h-4 w-4" />
                        )}
                        تایید
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setRejectTarget(row);
                          setRejectReason("");
                        }}
                        disabled={busyId === row.id}
                        className="rounded-xl font-bold text-destructive hover:text-destructive"
                      >
                        <XCircle className="ml-1 h-4 w-4" />
                        رد
                      </Button>
                    </>
                  ) : row.status === "APPROVED" && row.user.studentCode ? (
                    <button
                      onClick={() => copyCode(row.user.studentCode as string)}
                      title="کپی کد اشتراک"
                      className="group flex items-center gap-2 rounded-xl border-2 border-dashed border-emerald-500/40 bg-emerald-500/5 px-3.5 py-1.5 transition hover:border-emerald-500/70"
                      dir="ltr"
                    >
                      <GraduationCap className="h-4 w-4 text-emerald-600" />
                      <span className="font-mono text-base font-black tracking-[0.25em] text-emerald-700 dark:text-emerald-300">
                        {row.user.studentCode}
                      </span>
                      <Copy className="h-3.5 w-3.5 text-muted-foreground transition group-hover:text-emerald-600" />
                    </button>
                  ) : null}
                  {/* card image preview — private document, streamed from the
                      authenticated route (owner/reviewer only), never from /f */}
                  <Button
                    size="icon"
                    variant="outline"
                    className="h-9 w-9 rounded-xl"
                    disabled={!row.cardUploadId}
                    onClick={() =>
                      row.cardUploadId &&
                      setPreviewImage({
                        url: `/api/student-cards/${row.cardUploadId}`,
                        name: `${row.firstName} ${row.lastName}`,
                      })
                    }
                    aria-label="مشاهده تصویر کارت دانشجویی"
                    title={row.cardUploadId ? "مشاهده کارت دانشجویی" : "مدرک این درخواست قابل بازیابی نیست"}
                  >
                    <ImageIcon className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* submitted metadata grid */}
              <div className="mt-3 grid grid-cols-2 gap-2 border-t pt-3 sm:grid-cols-3 lg:grid-cols-5">
                <MetaItem icon={UserRound} label="نام و نام خانوادگی" value={`${row.firstName} ${row.lastName}`} />
                <MetaItem icon={IdCard} label="کد ملی" value={toPersianDigits(row.nationalId)} ltr />
                <MetaItem icon={Calendar} label="تاریخ تولد" value={toPersianDigits(row.birthDate)} ltr />
                <MetaItem icon={Hash} label="شماره دانشجویی" value={toPersianDigits(row.studentNumber)} ltr />
                <MetaItem
                  icon={GraduationCap}
                  label="کد اشتراک کاربر"
                  value={row.user.studentCode ? toPersianDigits(row.user.studentCode) : "—"}
                  ltr
                  highlight={!!row.user.studentCode}
                />
              </div>

              {/* reviewed info / rejection reason */}
              {row.status !== "PENDING" && (
                <div className="mt-3">
                  {row.status === "REJECTED" && row.rejectionReason ? (
                    <div className="flex items-start gap-2.5 rounded-xl border border-destructive/25 bg-destructive/5 p-3 text-xs leading-5">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                      <div>
                        <b>علت رد (نمایش‌داده‌شده به کاربر): </b>
                        {row.rejectionReason}
                      </div>
                    </div>
                  ) : null}
                  {row.reviewedAt && (
                    <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                      بررسی‌شده توسط <b className="text-foreground/80">{row.reviewedBy}</b> —{" "}
                      {formatJalali(row.reviewedAt)}
                    </p>
                  )}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* approve confirm */}
      <AlertDialog open={!!approveTarget} onOpenChange={(open) => !open && setApproveTarget(null)}>
        <AlertDialogContent dir="rtl">
          <AlertDialogHeader>
            <AlertDialogTitle>تایید احراز هویت دانشجویی؟</AlertDialogTitle>
            <AlertDialogDescription>
              حساب <b>{approveTarget ? `${approveTarget.firstName} ${approveTarget.lastName}` : ""}</b> به حساب
              دانشجویی تبدیل می‌شود و یک <b>کد اشتراک ۸ رقمی منحصربه‌فرد</b> برای او صادر خواهد شد. این کد در
              پروفایل کاربر نمایش داده می‌شود و کدهای تخفیف «ویژه دانشجویان» برای او فعال می‌شوند.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className="rounded-xl">انصراف</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => approveTarget && approve(approveTarget)}
              className="rounded-xl bg-emerald-600 font-bold text-white hover:bg-emerald-700"
            >
              <Check className="ml-1.5 h-4 w-4" />
              بله، تایید می‌کنم
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* reject reason dialog */}
      <Dialog open={!!rejectTarget} onOpenChange={(open) => !open && setRejectTarget(null)}>
        <DialogContent className="rounded-2xl sm:max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <XCircle className="h-5 w-5 text-destructive" />
              رد درخواست دانشجویی
            </DialogTitle>
            <DialogDescription>
              علت رد را بنویسید — این متن دقیقاً در پنل کاربری{" "}
              <b>{rejectTarget ? `${rejectTarget.firstName} ${rejectTarget.lastName}` : ""}</b> نمایش داده می‌شود تا
              بتواند در درخواست بعدی آن را اصلاح کند.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="reject-reason">علت رد درخواست</Label>
            <Textarea
              id="reject-reason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value.slice(0, 500))}
              placeholder="مثلاً: تصویر کارت دانشجویی ناخواناست — تصویر واضح‌تری از کارت ارسال کنید"
              className="min-h-24 rounded-xl"
            />
            <p className="text-[10px] text-muted-foreground">{toPersianDigits(rejectReason.length)}/۵۰۰ نویسه</p>
          </div>
          <DialogFooter className="mt-2 gap-2">
            <Button variant="outline" onClick={() => setRejectTarget(null)} className="rounded-xl" disabled={rejecting}>
              انصراف
            </Button>
            <Button
              onClick={reject}
              disabled={rejecting}
              className="rounded-xl bg-destructive font-bold text-destructive-foreground hover:bg-destructive/90"
            >
              {rejecting ? (
                <>
                  <Loader2 className="ml-2 h-4 w-4 animate-spin" /> در حال ثبت...
                </>
              ) : (
                <>
                  <XCircle className="ml-2 h-4 w-4" /> رد درخواست
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* student card image preview */}
      <Dialog open={!!previewImage} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent className="rounded-2xl sm:max-w-lg" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm font-bold">
              <GraduationCap className="h-4.5 w-4.5 text-primary" />
              کارت دانشجویی {previewImage?.name}
            </DialogTitle>
            <DialogDescription className="sr-only">تصویر کارت دانشجویی ارسال‌شده</DialogDescription>
          </DialogHeader>
          {previewImage && (
            <img
              src={previewImage.url}
              alt={`کارت دانشجویی ${previewImage.name}`}
              className="max-h-[65vh] w-full rounded-xl border object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatCard({
  title,
  value,
  icon,
  tone,
}: {
  title: string;
  value: number;
  icon: React.ReactNode;
  tone: "amber" | "emerald" | "destructive" | "primary";
}) {
  const toneClasses = {
    amber: "bg-amber-500/10 text-amber-600",
    emerald: "bg-emerald-500/10 text-emerald-600",
    destructive: "bg-destructive/10 text-destructive",
    primary: "bg-primary/10 text-primary",
  };
  return (
    <Card className="flex items-center gap-3 rounded-2xl p-3.5">
      <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${toneClasses[tone]}`}>
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-bold text-muted-foreground">{title}</div>
        <div className="text-xl font-black">{toPersianDigits(value)}</div>
      </div>
    </Card>
  );
}

function MetaItem({
  icon: Icon,
  label,
  value,
  ltr,
  highlight,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
  ltr?: boolean;
  highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border px-3 py-2 ${
        highlight ? "border-emerald-500/30 bg-emerald-500/5" : "bg-muted/30"
      }`}
    >
      <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
        <Icon className="h-3 w-3" />
        {label}
      </div>
      <div className={`mt-0.5 truncate text-xs font-bold ${ltr ? "font-mono" : ""}`} dir={ltr ? "ltr" : undefined}>
        {value}
      </div>
    </div>
  );
}
