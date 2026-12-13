import { formatToman } from "@/lib/fa";

type Invoice = {
  status: string; paymentStatus: string; total: number;
  aiDiscount: number; walletSpend: number; cashbackAmount: number;
};

export function PaymentBreakdown({ order }: { order: Invoice }) {
  const paid = order.paymentStatus === "PAID";
  const canceled = order.status === "CANCELED";
  const line = (label: string, value: number) => (
    <div className="flex justify-between gap-2"><span>{label}</span><span>{formatToman(value)}</span></div>
  );
  return <>
    {order.aiDiscount > 0 && line("تخفیف هوش نخل", -order.aiDiscount)}
    {!canceled && order.walletSpend > 0 && <>
      {line(paid ? "پرداخت از کیف پول" : "رزرو از کیف پول", order.walletSpend)}
      {line(paid ? "پرداخت از درگاه" : "ماندهٔ درگاه", order.total - order.walletSpend)}
    </>}
    {!canceled && paid && order.cashbackAmount > 0 && line("کش‌بک واریزی", order.cashbackAmount)}
    {canceled && paid && <p>سفارش لغو شده؛ بازگشت وجه بانکی نیازمند پیگیری جداگانه است.</p>}
  </>;
}
