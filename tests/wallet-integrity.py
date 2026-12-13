"""Isolated SQLite tests; never uses NAKHL_SQLITE_PATH."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory

with TemporaryDirectory() as tmp:
    path = Path(tmp)/"test.sqlite"
    db = sqlite3.connect(path, isolation_level=None)
    files = sorted((Path(__file__).resolve().parents[1]/"migrations").glob("*.sql"))
    for f in files:
        if f.name[:4] <= '0010':
            db.executescript(f.read_text())
    db.execute("INSERT INTO User(id,phone,updatedAt) VALUES ('u','TEST',CURRENT_TIMESTAMP)")
    db.execute("""INSERT INTO "Order"(id,orderNumber,userId,type,status,subtotal,total,updatedAt)
        VALUES('o','TEST','u','PICKUP','PENDING_PAYMENT',100000,100000,CURRENT_TIMESTAMP)""")
    before = [db.execute('SELECT * FROM "' + t + '"').fetchone() for t in ['User','Order']]
    for f in files:
        if f.name[:4] > '0010':
            db.executescript(f.read_text())
    for t, old in zip(['User','Order'],before):
        assert db.execute('SELECT * FROM "'+t+'"').fetchone()[:len(old)] == old
    def balance():
        return db.execute('SELECT walletBalance FROM User').fetchone()[0]
    assert balance()==0 and not db.execute("SELECT * FROM WalletTransaction").fetchall()
    db.execute("PRAGMA foreign_keys=ON")
    def race(sql):
        def write(_):
            conn = sqlite3.connect(path,timeout=10,isolation_level=None)
            try:
                return conn.execute(sql).rowcount
            finally:
                conn.close()
        with ThreadPoolExecutor(max_workers=8) as pool:
            return sum(pool.map(write,range(16)))
    adjust="""INSERT INTO WalletTransaction(id,userId,type,amount,balanceAfter,adminUsername)
        SELECT 'adj',id,'ADMIN_ADJUST',30000,walletBalance+30000,'admin' FROM User WHERE id='u'
        ON CONFLICT(id) DO NOTHING"""
    assert race(adjust)==1 and balance()==30000
    spend="""UPDATE "Order" SET walletSpend=30000,walletHoldUntil=CURRENT_TIMESTAMP,paymentStatus='PENDING',
        status='PENDING_PAYMENT' WHERE walletSpend=0 AND paymentStatus!='PAID'"""
    fail="""UPDATE "Order" SET paymentStatus='FAILED',status='PAYMENT_FAILED'
        WHERE paymentStatus='PENDING' AND verifyAuthority IS NULL"""
    assert race(spend)==1 and balance()==0
    db.executescript("""CREATE TRIGGER test_failure BEFORE INSERT ON WalletTransaction WHEN NEW.type='REFUND'
       BEGIN SELECT RAISE(ABORT,'disk error'); END;""")
    try:
        db.execute(fail)
        raise AssertionError("ledger failure not propagated")
    except sqlite3.IntegrityError:
        pass
    assert balance()==0 and db.execute('SELECT walletSpend FROM "Order"').fetchone()==(30000,)
    db.execute('DROP TRIGGER test_failure')
    assert race(fail)==1 and balance()==30000
    assert race(spend)==1 and balance()==0
    db.execute("""UPDATE "Order" SET verifyAuthority='test'""")
    assert race(fail)==0 and balance()==0
    db.execute("""UPDATE "Order" SET paymentStatus='PAID',status='PAID',verifyAuthority=NULL,cashbackPending=1""")
    assert race("""UPDATE "Order" SET cashbackAmount=3000,cashbackPending=0 WHERE cashbackPending=1""")==1
    assert balance()==3000
    assert race("""UPDATE "Order" SET status='CANCELED' WHERE status='PAID'""")==1
    assert balance()==30000
    running=0
    for value,after in db.execute("SELECT amount,balanceAfter FROM WalletTransaction ORDER BY rowid"):
        running+=value
        assert running==after
    assert running==balance()
    assert db.execute('pragma foreign_key_check').fetchall()==[]
    assert db.execute('pragma integrity_check').fetchone()==('ok',)
    print("PASS: additive upgrade, 16 writers, retry, ledger rollback, verification lock, cashback and cancellation")
