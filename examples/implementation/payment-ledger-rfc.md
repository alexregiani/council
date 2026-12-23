# RFC-014: Multi-Currency Real-Time Payment Webhook & Wallet Ledger Engine

**Target Scale:** 4,500 webhook events/sec peak across Stripe, Adyen, and Wise; 12 currencies.

## Proposed Architecture
1. **Webhook Ingestion (`POST /webhooks/:psp`):**
   - Parse JSON body via `express.json()`, then verify HMAC signature against `JSON.stringify(req.body)`.
   - Check Redis key `seen_evt:<event_id>` with `GET`. If absent, process payment and then call `SET seen_evt:<event_id> 1 EX 3600`.
2. **Wallet Balance Storage (PostgreSQL):**
   - Single table `wallets(merchant_id UUID PRIMARY KEY, currency TEXT, balance DOUBLE PRECISION)`.
   - On payout or charge settlement: `UPDATE wallets SET balance = balance + $1 WHERE merchant_id = $2`.
   - FX conversions convert intermediate amounts using IEEE-754 JS `number` multiplied by cached hourly spot rates.
3. **Downstream Event Publishing:**
   - Immediately after committing the PostgreSQL `UPDATE`, the Node handler publishes `wallet.updated` to Redis Pub/Sub so the Invoicing and Tax microservices update their projections.
4. **Hot-Merchant Concurrency:**
   - Top 3 marketplace merchants represent 65% of volume; all events for a merchant serialize on a single `SELECT ... FOR UPDATE` row lock on `wallets` during synchronous outbound Fraud API calls (p99 = 850ms).
