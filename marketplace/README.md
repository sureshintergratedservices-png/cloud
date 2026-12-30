# SIS Marketplace

Zepto-inspired multi-vendor marketplace frontend for SIS. This is an isolated project folder so the existing SIS B2B lead marketplace remains untouched.

## Preview features
- Responsive customer storefront, search, category filters and product cards
- Shopping cart with quantity controls and subtotal
- Seller and admin portal preview screens
- Sample catalog data only

## Production work still required
Secure backend authentication, D1 database, real seller/customer accounts, product CRUD, stock management, order creation, payment gateway, shipping, commission and payout workflows, privacy/terms, and end-to-end testing. Demo figures and sample catalog are not live data; do not accept real payments on this preview.

## Cloudflare Pages
Project root: `marketplace`; build command: blank; output directory: `public`.


Deployment note: Cloudflare Pages project `sis-marketplace` is connected to this repository. Its root directory is `/marketplace` and output directory is `public`.
