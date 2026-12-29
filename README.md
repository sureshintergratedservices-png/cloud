# SIS B2B Lead Marketplace (Cloudflare starter)

A starter MVP for SIS: Admin-created seller accounts, seller-wise lead assignment, locked lead details, QR/UPI payment requests with manual admin verification, and account status controls.

## Current deployment setup
- Cloudflare Pages project: `sis-b2b` (`sis-b2b.pages.dev`)
- GitHub source: `sureshintergratedservices-png/cloud`, branch `main`
- D1 database: `sis-b2b-db`, bound to the Pages Function as `DB` in production and preview
- Database schema: `schema.sql` has been applied; tables `users`, `leads`, `assignments`, `payments`, and `sessions` are present
- First administrator account still needs to be provisioned securely before login can succeed

## Stack
- Cloudflare Pages (free `*.pages.dev` subdomain)
- Pages Functions for server-side API
- Cloudflare D1 for database
- No payment gateway: seller scans your UPI QR, submits UTR, admin verifies against the bank/UPI account before unlock.

## Important before production
1. This is a starter MVP, not a security-audited production system.
2. Configure a strong `SESSION_SECRET` using Cloudflare Pages environment secrets if/when the application code is updated to use it.
3. Set your real UPI ID and QR image in `public/config.js` and `public/upi-qr.png`.
4. Use HTTPS (Cloudflare Pages provides it).
5. Add an OTP provider before enabling OTP login; OTP is not implemented in this starter.
6. Keep customer data private and collect/record consent before sharing customer contact details with sellers. Publish a privacy policy and terms.
7. Back up D1 regularly and test admin recovery before launch.

## Deploy to Cloudflare Pages
1. Cloudflare Pages project `sis-b2b` is connected to this repository's `main` branch.
2. Build command: leave blank. Build output directory: `public`.
3. D1 database binding name: `DB`, database: `sis-b2b-db`.
4. Apply `schema.sql` to D1 before first login.
5. Deploy from the connected GitHub branch. The production URL is `https://sis-b2b.pages.dev`.

## Create the first admin
After deployment, use the D1 console to insert an admin user. Password hashes are PBKDF2-SHA256 with 210,000 iterations. Generate a hash with this command in a trusted local Node.js environment:

```js
const { webcrypto } = require('node:crypto');
const password = 'REPLACE_WITH_A_LONG_UNIQUE_PASSWORD';
const salt = webcrypto.getRandomValues(new Uint8Array(16));
const key = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
const bits = await webcrypto.subtle.deriveBits({name:'PBKDF2', hash:'SHA-256', salt, iterations:210000}, key, 256);
const b64 = b => Buffer.from(b).toString('base64url');
console.log(`pbkdf2$210000$${b64(salt)}$${b64(bits)}`);
```

Then insert (replace values):

```sql
INSERT INTO users (login_id, name, password_hash, role, status)
VALUES ('SISADMIN', 'SIS Super Admin', 'PASTE_HASH_HERE', 'admin', 'active');
```

Login ID: `SISADMIN`. Keep the password private. Never store plain-text passwords.

## Configure UPI
Edit `public/config.js`:
- `upiId`: your verified UPI ID
- `payeeName`: displayed payee name
- `qrImage`: path to your QR image, e.g. `/upi-qr.png`

Do not treat a screenshot or seller-entered UTR as proof of payment. Admin must verify the credit in the bank/UPI account and then approve the payment in the dashboard.

## Included MVP functions
- Admin login and seller account creation
- Seller activation, suspension and permanent blocking
- Admin creates leads and assigns them to selected sellers
- Each seller sees only leads assigned to that seller
- Seller sees masked lead details until paid and approved
- Seller submits UTR and amount; payment remains pending
- Admin approves/rejects; approved payment unlocks the assigned lead
- Basic dashboard counts and lead/payment history

## Not included yet
OTP/SMS, automatic UPI reconciliation, refunds, bulk Excel import, WhatsApp notifications, advanced analytics, multi-language support, and native Android app. These can be added in later phases.
