-- 0011: Wallet & cashback (کیف پول و کش‌بک) — user wallet ledger + order origin/financial columns.
-- ---------------------------------------------------------------------------
-- Rationale (owner directive): a configurable percentage of each paid order
-- returns to the customer's in-site wallet as cashback (categories chosen by
-- the admin can be excluded), an SMS notifies the customer (toggleable in the
-- cashback settings tab), and the wallet itself is a full ledger: every
-- balance change (cashback, spend at checkout, refunds, admin adjustments)
-- writes exactly one auditable WalletTransaction row. The admin can also
-- reward orders placed through Nakhl AI with a special "AI discount" (percent
-- + minimum order amount, configured in General settings) — Order.source
-- records where each order was placed so the discount applies ONLY to AI
-- (chat) orders, never to manual cart orders.
--
-- Safety: purely additive — one new table + one defaulted column on User and
-- four defaulted columns on Order. No table rebuild, no data loss. Existing
-- users keep walletBalance=0; existing orders keep source='CART',
-- walletSpend/aiDiscount/cashbackAmount=0, which is exactly the old behaviour.
--
-- WalletTransaction.orderId is deliberately a plain indexed column WITHOUT a
-- foreign key: the compensating order-delete on checkout failure must never
-- be blocked by a financial ledger row.
--
-- Applies identically on Cloudflare D1 (wrangler d1 migrations apply)
-- and Docker/VPS (docker/migrate.mjs — forward-only, transactional).

CREATE TABLE "WalletTransaction" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "userId" TEXT NOT NULL,
 "type" TEXT NOT NULL,
 "amount" INTEGER NOT NULL,
 "balanceAfter" INTEGER NOT NULL,
 "orderId" TEXT,
 "note" TEXT,
 "adminUsername" TEXT,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "WalletTransaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "WalletTransaction_userId_createdAt_idx" ON "WalletTransaction"("userId","createdAt");
CREATE INDEX "WalletTransaction_orderId_idx" ON "WalletTransaction"("orderId");

ALTER TABLE "User" ADD COLUMN "walletBalance" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "Order" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'CART';
ALTER TABLE "Order" ADD COLUMN "walletSpend" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "aiDiscount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "cashbackAmount" INTEGER NOT NULL DEFAULT 0;
