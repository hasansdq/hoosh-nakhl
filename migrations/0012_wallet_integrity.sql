-- Additive only. SQLite and D1 execute each trigger with the initiating statement.
ALTER TABLE "Order" ADD COLUMN walletHoldUntil DATETIME;
ALTER TABLE "Order" ADD COLUMN verifyAuthority TEXT;
ALTER TABLE "Order" ADD COLUMN verifyStarted DATETIME;
ALTER TABLE "Order" ADD COLUMN cashbackPending BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN checkoutKey TEXT;
CREATE UNIQUE INDEX Order_checkoutKey_key ON "Order"(checkoutKey);
CREATE INDEX Order_walletHoldUntil_idx ON "Order"(walletHoldUntil);
CREATE INDEX Order_cashbackPending_idx ON "Order"(cashbackPending);
CREATE INDEX Order_verifyStarted_idx ON "Order"(verifyStarted);

-- Each debit is a compare-and-set on the order. The ledger and balance
-- commit together, including on disk errors or constraint violations.
CREATE TRIGGER nakhl_wallet_spend AFTER UPDATE OF walletSpend ON "Order"
WHEN NEW.walletSpend > 0 AND NEW.walletSpend <> OLD.walletSpend
BEGIN
 SELECT CASE WHEN OLD.walletSpend <> 0 OR NEW.walletSpend > NEW.total
   OR NEW.paymentStatus <> 'PENDING' OR NEW.status <> 'PENDING_PAYMENT'
   OR NEW.walletHoldUntil IS NULL OR NOT EXISTS
    (SELECT 1 FROM User WHERE id=NEW.userId AND walletBalance>=NEW.walletSpend)
   THEN RAISE(ABORT,'invalid wallet reservation') END;
 UPDATE User SET walletBalance=walletBalance-NEW.walletSpend WHERE id=NEW.userId;
 INSERT INTO WalletTransaction(id,userId,type,amount,balanceAfter,orderId,note)
 SELECT lower(hex(randomblob(16))),id,'SPEND',-NEW.walletSpend,walletBalance,NEW.id,'برداشت برای سفارش'
 FROM User WHERE id=NEW.userId;
END;

CREATE TRIGGER nakhl_wallet_credit AFTER UPDATE OF cashbackAmount ON "Order"
WHEN OLD.cashbackAmount=0 AND NEW.cashbackAmount>0
BEGIN
 SELECT CASE WHEN NEW.paymentStatus<>'PAID' OR NEW.status='CANCELED'
   OR NOT EXISTS(SELECT 1 FROM User WHERE id=NEW.userId AND walletBalance<=2147483647-NEW.cashbackAmount)
   THEN RAISE(ABORT,'invalid cashback') END;
 UPDATE User SET walletBalance=walletBalance+NEW.cashbackAmount WHERE id=NEW.userId;
 INSERT INTO WalletTransaction(id,userId,type,amount,balanceAfter,orderId,note)
 SELECT lower(hex(randomblob(16))),id,'CASHBACK',NEW.cashbackAmount,walletBalance,NEW.id,'کش‌بک خرید'
 FROM User WHERE id=NEW.userId;
END;

CREATE TRIGGER nakhl_wallet_release AFTER UPDATE OF status,paymentStatus ON "Order"
WHEN (NEW.status='CANCELED' AND OLD.status<>'CANCELED')
 OR (NEW.paymentStatus='FAILED' AND OLD.paymentStatus<>'FAILED' AND NEW.status<>'CANCELED')
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM User WHERE id=NEW.userId AND walletBalance<=2147483647-NEW.walletSpend)
   THEN RAISE(ABORT,'wallet refund unavailable') END;
 UPDATE User SET walletBalance=walletBalance+NEW.walletSpend WHERE id=NEW.userId AND NEW.walletSpend>0;
 INSERT INTO WalletTransaction(id,userId,type,amount,balanceAfter,orderId,note)
 SELECT lower(hex(randomblob(16))),id,'REFUND',NEW.walletSpend,walletBalance,NEW.id,'بازگشت اعتبار سفارش'
 FROM User WHERE id=NEW.userId AND NEW.walletSpend>0;
 INSERT INTO WalletTransaction(id,userId,type,amount,balanceAfter,orderId,note)
 SELECT lower(hex(randomblob(16))),id,'CASHBACK_REVERSE',-min(walletBalance,NEW.cashbackAmount),
 max(0,walletBalance-NEW.cashbackAmount),NEW.id,'لغو سفارش؛ کش‌بک اولیه: ' || NEW.cashbackAmount
 FROM User WHERE id=NEW.userId AND NEW.status='CANCELED' AND NEW.cashbackAmount>0;
 UPDATE User SET walletBalance=max(0,walletBalance-NEW.cashbackAmount)
 WHERE id=NEW.userId AND NEW.status='CANCELED' AND NEW.cashbackAmount>0;
 UPDATE "Order" SET walletSpend=0,walletHoldUntil=NULL,cashbackPending=0,verifyAuthority=NULL,verifyStarted=NULL WHERE id=NEW.id;
END;

CREATE TRIGGER nakhl_wallet_adjust AFTER INSERT ON WalletTransaction
WHEN NEW.type='ADMIN_ADJUST'
BEGIN
 SELECT CASE WHEN NEW.amount=0 OR NEW.balanceAfter NOT BETWEEN 0 AND 2147483647 OR NOT EXISTS
 (SELECT 1 FROM User WHERE id=NEW.userId AND walletBalance+NEW.amount=NEW.balanceAfter)
 THEN RAISE(ABORT,'invalid wallet adjustment') END;
 UPDATE User SET walletBalance=NEW.balanceAfter WHERE id=NEW.userId;
END;
ALTER TABLE PaymentAttempt ADD COLUMN walletPart INTEGER;
