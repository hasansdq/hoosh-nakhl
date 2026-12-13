import { db } from "@/lib/db";
import {
  DEFAULT_BUSINESS_HOURS,
  describeBusinessHours,
  normalizeBusinessHours,
  type BusinessHours,
} from "@/lib/hours";

// ============ Settings type definitions ============

export interface AISettings {
  provider: "zai" | "openai" | "openrouter";
  apiKey: string;
  model: string;
  baseUrl: string; // optional custom base URL override
  temperature: number;
  maxTokens: number;
  topP: number;
  presencePenalty: number;
  frequencyPenalty: number;
  systemPromptExtra: string; // additional instructions from admin
  maxHistoryMessages: number; // chat context window
  requestTimeout: number; // seconds
  friendlyTone: boolean;
  suggestBestSellers: boolean;
  allowSmallTalk: boolean;
  maxItemsPerOrder: number;
}

export interface SMSSettings {
  provider: "none" | "melipayamak" | "smsir";
  devMode: boolean; // show OTP in UI (for testing)
  otpTemplate: string; // message template with {code} placeholder
  otpTtlMinutes: number;
  otpLength: number;
  // Melipayamak
  melipayamakAuthType: "apikey" | "password";
  melipayamakApiKey: string;
  melipayamakUsername: string;
  melipayamakPassword: string;
  melipayamakFrom: string;
  /** کد پترن خدماتی (bodyId) — از پنل ملی‌پیامک؛ خالی = ارسال ساده */
  melipayamakPatternCode: string;
  // SMS.IR
  smsirApiKey: string;
  smsirFrom: string;
  smsirTemplateId: string;
  smsirOtpParam: string;
}

export interface PaymentSettings {
  merchantId: string;
  sandbox: boolean;
  simulationMode: boolean; // simulate gateway locally (no real merchant needed)
  currency: string;
  description: string;
  callbackUrl: string;
}

export interface GeneralSettings {
  restaurantName: string;
  restaurantTagline: string;
  address: string;
  phone: string;
  email: string;
  /** متن نمایشی ساعات کاری — همیشه از businessHours مشتق می‌شود (نوشتن دستی حذف شد) */
  workingHours: string;
  /** ساعات کاری ساختاریافته: ناهار و شام — مبنای بج «الان باز/بسته» و گیت سفارش */
  businessHours: BusinessHours;
  taxPercent: number; // VAT percent (10)
  deliveryFee: number; // Toman
  minOrderAmount: number;
  freeDeliveryOver: number; // 0 = disabled
  city: string;
  instagram: string;
  telegram: string;
  aboutText: string;
  /** تخفیف هوش نخل — فقط سفارش‌هایی که از گفتگوی هوش نخل ثبت شوند (نه سبد دستی) */
  aiDiscountEnabled: boolean;
  /** درصد تخفیف هوش نخل (۰..۵۰) */
  aiDiscountPercent: number;
  /** حداقل مبلغ سبد (تومان) برای تعلق تخفیف هوش — ۰ = بدون شرط */
  aiDiscountMinOrder: number;
}

export interface CashbackSettings {
  /** کلید اصلی کش‌بک — تا زمان فعال‌شدن، هیچ سفارشی کش‌بک نمی‌گیرد */
  enabled: boolean;
  /** درصد کش‌بک از مبنای واجد شرایط (۰..۵۰) */
  percent: number;
  /** دسته‌های بدون کش‌بک — اقلام این دسته‌ها از مبنای محاسبه حذف می‌شوند */
  excludedCategoryIds: string[];
  /** حداقل مبلغ قابل پرداخت سفارش برای واجد شدن (تومان) — ۰ = بدون شرط */
  minOrderTotal: number;
  /** سقف کش‌بک هر سفارش (تومان) — ۰ = نامحدود */
  maxPerOrder: number;
  /** پرداخت از کیف پول در تسویه فعال باشد؟ */
  walletEnabled: boolean;
  /** پس از تعلق کش‌بک، پیامک اطلاع‌رسانی برای مشتری ارسال شود؟ */
  smsNotify: boolean;
  /** متن پیامک کش‌بک — متغیرها: {amount} {balance} {orderNumber} {restaurant} */
  smsTemplate: string;
}

export interface BaranSettings {
  /** کلید اصلی — تا زمان فعال‌شدن، همهٔ متدهای api/ApiServiceBaran پاسخ 503 می‌دهند */
  enabled: boolean;
  /** کلید API — در هدر X-Api-Key / Authorization: Bearer / کوئری apikey پذیرفته می‌شود */
  apiKey: string;
  /** الزام کلید (اگر نرم‌افزار امکان ارسال هدر را نداشت، خاموش شود) */
  requireKey: boolean;
  /** ساخت دسته‌بندی منو از زیرگروه (پیش‌فرض) یا سرگروه باران */
  categoryLevel: "group" | "main";
  /** مدیریت موجودی از باران (IgnoreStock/RemainCount → isAvailable) */
  stockSync: boolean;
  /** ChangeType=2 → مخفی‌سازی آیتم به‌جای حذف (حفظ تاریخ سفارش‌ها) */
  hideDeleted: boolean;
  /** ارسال سفارش‌های «در انتظار پرداخت» هم به باران (پیش‌فرض: فقط پرداخت‌شده‌ها) */
  includePendingOrders: boolean;
}

// ============ Defaults ============

export const DEFAULT_AI_SETTINGS: AISettings = {
  provider: "zai",
  apiKey: "",
  model: "",
  baseUrl: "",
  temperature: 0.7,
  maxTokens: 900,
  topP: 0.95,
  presencePenalty: 0,
  frequencyPenalty: 0,
  systemPromptExtra: "",
  maxHistoryMessages: 14,
  requestTimeout: 60,
  friendlyTone: true,
  suggestBestSellers: true,
  allowSmallTalk: true,
  maxItemsPerOrder: 30,
};

export const DEFAULT_SMS_SETTINGS: SMSSettings = {
  provider: "none",
  devMode: false,
  otpTemplate: "رستوران نخل\nکد تأیید شما: {code}\nاین کد تا {ttl} دقیقه معتبر است.",
  otpTtlMinutes: 3,
  otpLength: 5,
  melipayamakAuthType: "apikey",
  melipayamakApiKey: "",
  melipayamakUsername: "",
  melipayamakPassword: "",
  melipayamakFrom: "",
  melipayamakPatternCode: "",
  smsirApiKey: "",
  smsirFrom: "",
  smsirTemplateId: "",
  smsirOtpParam: "CODE",
};

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettings = {
  merchantId: "",
  sandbox: false,
  simulationMode: false,
  currency: "IRR",
  description: "پرداخت سفارش رستوران نخل",
  callbackUrl: "",
};

export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  restaurantName: "رستوران نخل",
  restaurantTagline: "طعم اصیل رفسنجان، با نوآوری هوش مصنوعی",
  address: "رفسنجان، بلوار شهید مطهری، نبش کوچه نخل، پلاک ۱۲",
  phone: "03434300000",
  email: "info@nakhl-rafsanjan.ir",
  workingHours: "ناهار ۱۲:۰۰ تا ۱۶:۰۰ • شام ۱۹:۰۰ تا ۲۴:۰۰",
  businessHours: DEFAULT_BUSINESS_HOURS,
  taxPercent: 10,
  deliveryFee: 35000,
  minOrderAmount: 100000,
  freeDeliveryOver: 500000,
  city: "رفسنجان",
  instagram: "nakhl.rafsanjan",
  telegram: "nakhl_restaurant",
  aboutText:
    "رستوران نخل رفسنجان با بیش از یک دهه تجربه در ارائه غذاهای اصیل ایرانی، اکنون با هوش مصنوعی «هوش نخل» تجربه سفارش‌دهی جدیدی را به شما هدیه می‌دهد. مثل حضوری سفارش بدهید، اما از هر جای شهر!",
  aiDiscountEnabled: false,
  aiDiscountPercent: 5,
  aiDiscountMinOrder: 0,
};

export const DEFAULT_CASHBACK_SETTINGS: CashbackSettings = {
  enabled: false,
  percent: 3,
  excludedCategoryIds: [],
  minOrderTotal: 0,
  maxPerOrder: 0,
  walletEnabled: true,
  smsNotify: true,
  smsTemplate:
    "{restaurant}\nکش‌بک سفارش {orderNumber} به مبلغ {amount} تومان به کیف پول شما اضافه شد.\nموجودی فعلی کیف پول: {balance} تومان",
};

export const DEFAULT_BARAN_SETTINGS: BaranSettings = {
  enabled: false,
  apiKey: "",
  requireKey: true,
  categoryLevel: "group",
  stockSync: true,
  hideDeleted: true,
  includePendingOrders: false,
};

// ============ Manager ============

export type SettingsGroup = "ai" | "sms" | "payment" | "general" | "baran" | "cashback";

type AnySettings = AISettings | SMSSettings | PaymentSettings | GeneralSettings | BaranSettings | CashbackSettings;

const DEFAULT_SETTINGS: Record<SettingsGroup, AnySettings> = {
  ai: DEFAULT_AI_SETTINGS,
  sms: DEFAULT_SMS_SETTINGS,
  payment: DEFAULT_PAYMENT_SETTINGS,
  general: DEFAULT_GENERAL_SETTINGS,
  baran: DEFAULT_BARAN_SETTINGS,
  cashback: DEFAULT_CASHBACK_SETTINGS,
};

interface SettingsCache {
  data: Record<string, unknown>;
  loadedAt: number;
}

const CACHE_TTL = 15_000; // 15s — settings change rarely
const globalCache = globalThis as unknown as {
  __nakhlSettings?: Map<string, SettingsCache>;
};
const cache: Map<string, SettingsCache> = (globalCache.__nakhlSettings ??= new Map());

function deepMerge<T>(base: T, override: Partial<T> | null | undefined): T {
  if (!override) return base;
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(override as Record<string, unknown>)) {
    if (v !== undefined) result[k] = v;
  }
  return result as T;
}

export async function getSettings<T extends AnySettings>(group: SettingsGroup): Promise<T> {
  const defaults = DEFAULT_SETTINGS[group];

  const cached = cache.get(group);
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL) {
    // Invariant: callers instantiate T as the settings type that matches
    // `group` (ai→AISettings, sms→SMSSettings, …) — this cast is the single
    // union→generic boundary of the settings API.
    return postProcess(group, deepMerge(defaults, cached.data as Partial<T>) as unknown as Record<string, unknown>) as T;
  }

  try {
    const row = await db.setting.findUnique({ where: { key: group } });
    const parsed = row ? (JSON.parse(row.value) as Record<string, unknown>) : {};
    cache.set(group, { data: parsed, loadedAt: Date.now() });
    return postProcess(group, deepMerge(defaults, parsed as Partial<T>) as unknown as Record<string, unknown>) as T;
  } catch {
    return defaults as T;
  }
}

/** مشتق‌سازی بعد از خواندن: متن workingHours همیشه از بازه‌های ساختاریافته ساخته می‌شود
 *  (مقدار متنِ ذخیره‌شدهٔ قدیمی نادیده گرفته می‌شود) */
function postProcess(group: SettingsGroup, merged: Record<string, unknown>): unknown {
  if (group !== "general") return merged;
  const hours = normalizeBusinessHours(merged.businessHours);
  return { ...merged, businessHours: hours, workingHours: describeBusinessHours(hours) };
}

export async function saveSettings(
  group: SettingsGroup,
  values: Record<string, unknown>
): Promise<void> {
  const current = await db.setting.findUnique({ where: { key: group } });
  const merged = current
    ? { ...JSON.parse(current.value), ...values }
    : values;
  await db.setting.upsert({
    where: { key: group },
    update: { value: JSON.stringify(merged), group },
    create: { key: group, value: JSON.stringify(merged), group },
  });
  cache.delete(group);
}

export function invalidateSettingsCache(group?: SettingsGroup): void {
  if (group) cache.delete(group);
  else cache.clear();
}

/** Mask sensitive settings before sending to client */
export function maskSecrets<T extends object>(obj: T): T {
  const masked = { ...obj };
  const secretKeys = [
    "apiKey",
    "password",
    "melipayamakPassword",
    "melipayamakApiKey",
    "smsirApiKey",
    "merchantId",
  ];
  for (const key of secretKeys) {
    if (key in masked && typeof masked[key] === "string" && masked[key]) {
      const val = masked[key] as string;
      (masked as Record<string, unknown>)[key] =
        val.length > 6 ? `${val.slice(0, 3)}${"•".repeat(Math.min(val.length - 6, 12))}${val.slice(-3)}` : "••••••";
    }
  }
  return masked;
}

