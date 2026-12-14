# Dek450 Owner Portal

The static owner portal calls the existing AppDeploy backend. The public shop reads CEO-approved products and branch inventory from that same backend. Staff can still record orders received by phone, WhatsApp, or in person.

## Shared sign-in code

Set `DEK450_SIGN_IN_CODE` through AppDeploy’s encrypted secret-entry form to require a shared code for branch staff. The value must contain 6 to 128 characters. Staff also use their personal password and assigned workspace. Setting or rotating the code requires staff to sign in again. CEO sign-in and sessions are independent of the shared staff code. Deploy the matching sign-in page before binding the secret.

## Retail rollout

1. For branches using time-based authenticators, configure `DEK450_STAFF_MFA_KEY` as a random 32-byte hex value in the encrypted AppDeploy settings. Branch staff enroll at their next password setup. Preserve this key across deployments and restores.
2. Set `DEK450_OWNER_TOTP` to the CEO's enrolled Base32 authenticator seed. The CEO must supply the current code on subsequent sign-ins. Existing owner authentication continues during setup.
3. To enable direct transfers, set `DEK450_WALLET_NAME` and `DEK450_WALLET_NUMBER` to the approved business wallet. A designated staff member reconciles references and amounts against actual wallet history. Refunds are issued through the original payment channel and recorded by the CEO.
4. To enable Paystack mobile money, set `DEK450_PAYSTACK_SECRET` with the merchant's live key. Configure the signed Paystack webhook at the deployed backend's `/api/retail/paystack` endpoint. Confirm a real payment and reconciliation during the merchant's pilot.
5. In Branch settings, confirm hours, pickup and delivery for each location. In Products & stock, enter verified quantities and prices, then enable storefront ordering for approved retail products. The existing website catalogue is an enquiry source until checkout is enabled for an item.

Public order links expire after 30 days. Backend access and cross-branch checks apply on every protected route. Business records remain in the existing database. Set operational retention and backup policies separately, confirm the hosting provider's restore capabilities, and run a restore drill before relying on backups. No customer records or payment credentials belong in Git.

## Storefront updates

Save product details, branch prices, stock, hours and delivery settings in the owner dashboard. The same database supplies the storefront, product pages and assistant. Visible customer pages check for changes every 15 seconds and refresh when they regain focus. Checkout verifies the current cart before submitting and preserves order prices already recorded.

New products can be shown for enquiries while online ordering and visibility are managed separately. Private staff accounts, customer data and internal notes remain in the dashboard.

## Local preview

Run `node serve.mjs` from the repository root. This serves the static files and uses the configured backend URL in `public/src/api.js`.
