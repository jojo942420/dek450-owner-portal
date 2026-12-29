# Paystack test service

This is a test-only Node.js service for Spaceship, with separate credentials and order records for Dek450 and PK Green. Neither live storefront uses it yet. Its database is a payment staging ledger. It does not update the current AppDeploy order database.

1. Create a separate MySQL test database and run `schema.sql`. Configure a Node.js 22+ application in Spaceship with startup file `server.cjs`. Install dependencies using `npm ci`.
2. Set `PAYMENT_DATABASE_URL`, `DEK450_PAYSTACK_TEST_KEY`, `PKGREEN_PAYSTACK_TEST_KEY`, `DEK450_PAYMENT_TOKEN` and `PKGREEN_PAYMENT_TOKEN` in the hosting environment. Generate each internal token independently from 32 random bytes encoded as hexadecimal. Use only Paystack test keys for the matching businesses.
3. Configure the Paystack test webhook for each profile at `/v1/dek450/webhook` and `/v1/pkgreen/webhook` under the test service's HTTPS mount path (for Spaceship staging, prefix both routes with `/paystack-test`). This version verifies the legacy `x-paystack-signature` header with the corresponding test secret key. Keep that key active while using this endpoint.
4. An authorized server sends a confirmed order to `POST /v1/<merchant>/checkout` with its bearer token and JSON fields `orderId`, `amount` (GHS pesewas) and `email`. The calling server must own the total and validate stock, delivery, payment eligibility and order status. Call from server code only. Read the verified test status with authenticated `GET /v1/<merchant>/orders/<orderId>`. A failed initialization reserves the same reference on retry. If Paystack reports that the reference already exists but the local link was never saved, reconcile that reference before attempting any replacement.
5. Run `npm test` for local fixture checks. Before any production cutover, test signed callbacks against Paystack and MySQL, connect the service to the authoritative order records, and validate successful, failed and abandoned checkout and duplicate notifications. This service intentionally rejects live keys.

While the automatic integration is in testing, create each confirmed order invoice in the matching Paystack dashboard after that merchant is activated. Include the website order reference. Match the successful transaction and amount in Paystack before recording payment and dispatching.

## Hosted sandbox check

Run from an authorized server environment with the merchant's existing staging token. For each merchant, use a new ID such as `smoke-dek450-01` and run `node smoke.mjs initialize dek450 smoke-dek450-01`. The command creates a test-only checkout for GHS 100. Open the returned checkout URL and complete it with Paystack's published test card details. Then run `node smoke.mjs status dek450 smoke-dek450-01`. The check passes only when the hosted ledger returns `paid` for that exact order. Repeat with `pkgreen` and a new order ID. The script never prints a token or needs a live API key.
