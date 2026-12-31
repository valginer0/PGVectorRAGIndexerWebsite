import Stripe from 'stripe';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import crypto from 'crypto';
import {
  normalizeTier, resolveTier, resolveSeats, editionForTier, validateDays,
  issuanceRecord,
  getSubscriptionPeriodEnd, computeExpiryDays, checkIdempotency,
  isTransientError, oneTimePurchase, assertPreviewEmail,
} from './lib/webhook-logic.js';

// ---------------------------------------------------------------------------
// License key generation (mirrors generate_license_key.py)
// ---------------------------------------------------------------------------

function generateLicenseKey(edition, orgName, seats, days, renewalCount = 0) {
  // Ensure valid numeric inputs for iat/exp
  const now = Math.floor(Date.now() / 1000);

  // Guard for invalid 'days' causing NaN exp (results in exp: null in JSON)
  const validDays = validateDays(days);
  const expiry = Math.floor(now + (validDays * 86400));

  const payload = {
    edition,
    org: orgName,
    seats: Number.isSafeInteger(parseInt(seats, 10)) ? parseInt(seats, 10) : 1,
    iat: now,
    exp: expiry,
    jti: crypto.randomUUID(),
    renewal_count: renewalCount,
  };

  // jti is logged because it is the revocation handle. Vercel's logs rotate,
  // so this is triage help, not the record — the record goes to Stripe metadata.
  console.log(`[generateLicenseKey] Payload: Edition=${payload.edition}, Org=${payload.org}, Seats=${payload.seats}, Expiry=${new Date(payload.exp * 1000).toISOString()}, jti=${payload.jti}`);

  return signLicensePayload(payload);
}

function signLicensePayload(payload) {
  // Resolve the private key from env var — supports two formats:
  //   1. Pure base64 body (no headers, no newlines) — most reliable in Vercel
  //   2. Full PEM (with -----BEGIN/END----- headers, real or literal \n)
  const rawKey = (process.env.LICENSE_PRIVATE_KEY || '').trim();
  let privateKey;
  if (!rawKey) {
    throw new Error('LICENSE_PRIVATE_KEY environment variable is missing');
  }

  if (rawKey.startsWith('-----')) {
    // Full PEM: normalize literal \n to real newlines
    privateKey = rawKey.replace(/\\n/g, '\n');
  } else {
    // Base64 body only: reconstruct PEM (insert newlines every 64 chars)
    const b64 = rawKey.replace(/\s/g, '');
    const lines = b64.match(/.{1,64}/g) || [];
    privateKey = `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
  }
  // Returns the payload too: the caller needs `jti` to record what it issued.
  const token = jwt.sign(payload, privateKey, { algorithm: 'RS256' });
  const [header, body, signature] = token.split('.');
  // Some parsable RSA keys have inconsistent components. Never deliver a
  // license the corresponding public key cannot verify, or mark it fulfilled.
  if (!crypto.verify('RSA-SHA256', Buffer.from(header + '.' + body),
    crypto.createPublicKey(privateKey), Buffer.from(signature, 'base64url'))) {
    throw new Error('License signing key failed signature self-check');
  }
  return { token, payload };
}

// ---------------------------------------------------------------------------
// Email delivery via Zoho Mail SMTP
// ---------------------------------------------------------------------------

function createTransporter() {
  const transport = nodemailer.createTransport({
    host: 'smtp.zoho.com',
    port: 465,
    secure: true,
    auth: {
      user: process.env.SMTP_USER,       // hello@ragvault.net
      pass: process.env.SMTP_PASSWORD,    // Zoho app-specific password
    },
  });
  return { sendMail(message) {
    assertPreviewEmail(message, process.env);
    return transport.sendMail(message);
  } };
}

/**
 * Tell a human that a paid checkout produced nothing.
 *
 * The permanent-failure branches below correctly return 200 so Stripe stops
 * retrying — but that is also the terminal state for a purchase where the card
 * was charged, no licence was minted and no email was sent. Until now the only
 * artifact was a console.error in a serverless log nobody reads.
 *
 * Deliberately cannot throw: an alerting failure must never turn a handled
 * failure into an unhandled one.
 */
async function sendFulfilmentAlert(reason, details = {}, deliveryUncertain = false) {
  const lines = Object.entries(details)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');

  // Always log, even if the email cannot go out.
  console.error(`[ALERT] Fulfilment failure — ${reason}\n${lines}`);

  try {
    const to = process.env.ALERT_EMAIL || process.env.SMTP_USER;
    if (!to) {
      console.error('[ALERT] No ALERT_EMAIL or SMTP_USER configured; alert not emailed.');
      return;
    }
    await createTransporter().sendMail({
      from: `"RagVault" <${process.env.SMTP_USER}>`,
      to,
      subject: `[RagVault] Fulfilment failed — ${reason}`,
      text:
        (deliveryUncertain
          ? `A paid checkout needs attention: license delivery or its completion record could not be confirmed.\n\n`
          : `A payment was processed but no licence was delivered.\n\n`) +
        `${lines}\n\n` +
        (deliveryUncertain
          ? `Stripe will retry. Check sent mail and the Checkout receipt before manual recovery; the license may already have been sent. Preserve the original key and expiry.\n`
          : `The customer has been charged and has received nothing. Check the Stripe dashboard for the id above, then issue the licence by hand.\n`),
    });
    console.log('[ALERT] Fulfilment alert sent.');
  } catch (e) {
    console.error('[ALERT] Could not send fulfilment alert:', e && e.message);
  }
}

// The name is typed by the buyer at checkout.
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

async function sendLicenseEmail(customerEmail, customerName, tier, licenseKey, seats, expiryDays, edition, expiresAt, selfService = false) {
  console.log(`[sendLicenseEmail] Preparing to send email to ${customerEmail} (Tier: ${tier})`);
  const transporter = createTransporter();
  const expiryDate = new Date(expiresAt !== undefined ? expiresAt * 1000 : Date.now() + expiryDays * 86400 * 1000).toLocaleDateString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric',
  });

  const tierDisplay = tier.charAt(0).toUpperCase() + tier.slice(1);

  // The purchased tier and the edition claim inside the key are not always the
  // same word: Enterprise is a price-list tier and the key it produces carries
  // the Organization edition, because that is the only edition the product
  // recognizes. Say so, or a buyer inspecting their key sees a tier they did
  // not buy and opens a support ticket.
  const resolvedEdition = edition || tier;
  const editionDiffers = resolvedEdition !== normalizeTier(tier);
  const editionDisplay = resolvedEdition.charAt(0).toUpperCase() + resolvedEdition.slice(1);
  const editionCell = editionDiffers
    ? `${editionDisplay} <span style="color: #9ca3af; font-size: 12px;">(${tierDisplay} plan)</span>`
    : editionDisplay;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <div style="background: linear-gradient(135deg, #6366f1, #8b5cf6); padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
        <h1 style="color: white; margin: 0; font-size: 24px;">🔑 Your RagVault License Key</h1>
      </div>
      <div style="background: #1e1e2e; padding: 30px; border-radius: 0 0 12px 12px; color: #e2e8f0;">
        <p>Hi${customerName ? ' ' + escapeHtml(customerName) : ''},</p>
        <p>Thank you for purchasing a <strong>${tierDisplay}${selfService ? ' Self-Service' : ''}</strong> license for RagVault!</p>

        <div style="background: #2d2d3f; border: 1px solid #4a4a5e; border-radius: 8px; padding: 20px; margin: 20px 0;">
          <p style="margin: 0 0 8px 0; color: #9ca3af; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em;">License Key</p>
          <code style="display: block; background: #1a1a2e; padding: 12px; border-radius: 6px; font-size: 11px; word-break: break-all; color: #a5b4fc;">${licenseKey}</code>
        </div>

        <table style="width: 100%; margin: 20px 0; color: #e2e8f0;">
          <tr><td style="padding: 6px 0; color: #9ca3af;">Edition</td><td style="padding: 6px 0; text-align: right;">${editionCell}</td></tr>
          <tr><td style="padding: 6px 0; color: #9ca3af;">Licensed Seats</td><td style="padding: 6px 0; text-align: right;">${seats}</td></tr>
          <tr><td style="padding: 6px 0; color: #9ca3af;">Valid Until</td><td style="padding: 6px 0; text-align: right;">${expiryDate}</td></tr>
        </table>

        <div style="background: #2d2d3f; border-radius: 8px; padding: 16px; margin: 20px 0;">
          <p style="margin: 0 0 8px 0; color: #9ca3af; font-size: 12px; text-transform: uppercase;">Activation</p>
          <p style="margin: 0 0 12px 0; font-size: 14px;">Not installed yet? Get RagVault at <a href="https://www.ragvault.net/#quickstart" style="color: #a5b4fc;">ragvault.net</a>. For a shared server, start with the <a href="https://github.com/valginer0/PGVectorRAGIndexer/blob/main/docs/DEPLOYMENT.md" style="color: #a5b4fc;">team deployment guide</a>.</p>
          <p style="margin: 0; font-size: 14px;"><strong>Windows and macOS:</strong> in RagVault, open <strong>Settings</strong>, click <strong>Enter License Key</strong>, paste the key above and click OK.</p>
          <p style="margin: 12px 0 0 0; font-size: 14px;"><strong>Linux, or a server without the desktop app:</strong> run this command on the computer where the RagVault server runs:</p>
          <code style="display: block; background: #1a1a2e; padding: 8px; border-radius: 4px; font-size: 11px; margin: 4px 0 0 0; overflow-wrap: anywhere; color: #a5b4fc;">rmdir ~/.pgvector-license 2&gt;/dev/null; mkdir -p ~/.pgvector-license &amp;&amp; echo '${licenseKey}' &gt; ~/.pgvector-license/license.key &amp;&amp; chmod 600 ~/.pgvector-license/license.key &amp;&amp; docker restart vector_rag_app</code>
          <p style="margin: 12px 0 0 0; font-size: 14px;"><strong>Already have a license key on this server?</strong> Add this one under <strong>Organization</strong>, <strong>Licenses</strong>, <strong>Add License Key</strong> in the latest RagVault version. The seats add up.</p>
        </div>

        ${selfService
          ? '<p>Self-Service: no technical support, setup assistance, or onboarding. Your license lasts 3,650 days from checkout creation, including all updates to your edition (including major versions) during that term. No automatic renewal.</p><p>Full refund on request within 14 days of payment. For refunds, billing, or license delivery issues, reply to this email or email hello@ragvault.net. A refunded license must no longer be used; it cannot be disabled remotely.</p><p><a href="https://www.ragvault.net/self-service-terms-2026-11-18.html" style="color: #a5b4fc;">Your purchase terms (2026-11-18)</a></p>'
          : '<p style="color: #9ca3af; font-size: 13px;">Need help? Reply to this email or visit <a href="https://www.ragvault.net" style="color: #a5b4fc;">ragvault.net</a>.</p>'}
      </div>
    </div>
  `;

  try {
    await transporter.sendMail({
      from: `"RagVault" <${process.env.SMTP_USER}>`,
      to: customerEmail,
      subject: `Your RagVault ${tierDisplay}${selfService ? ' Self-Service' : ''} License Key`,
      html,
    });
    console.log(`[sendLicenseEmail] SUCCESS: Email sent to ${customerEmail}`);
  } catch (error) {
    console.error(`[sendLicenseEmail] ERROR: Failed to send email to ${customerEmail}:`, error);
    throw error;
  }
}

// getSubscriptionPeriodEnd, normalizeTier, resolveSeats, etc.
// are imported from ./lib/webhook-logic.js

// ---------------------------------------------------------------------------
// Stripe webhook handler
// ---------------------------------------------------------------------------

// Vercel needs raw body for signature verification
export const config = {
  api: {
    bodyParser: false,
  },
};

async function getRawBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let event;

  try {
    const rawBody = await getRawBody(req);
    const sig = req.headers['stripe-signature'];

    if (!sig || !process.env.STRIPE_WEBHOOK_SECRET) {
      console.error('Missing signature or webhook secret');
      return res.status(400).json({ error: 'Missing signature' });
    }

    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2 });
    event = stripe.webhooks.constructEvent(
      rawBody,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
    console.log(`[Webhook] Signature Verified: ${event.type} (ID: ${event.id})`);

    // Safety check for other required secrets
    const requiredSecrets = ['SMTP_USER', 'SMTP_PASSWORD', 'LICENSE_PRIVATE_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_SECRET_KEY'];
    const missing = requiredSecrets.filter(s => !process.env[s]);
    if (missing.length > 0) {
      console.error(`[Webhook] CRITICAL: Missing environment variables: ${missing.join(', ')}`);
    } else {
      console.log('[Webhook] Heartbeat: All secrets present.');
    }
  } catch (err) {
    console.error('[Webhook] Signature verification failed:', err.message);
    return res.status(400).json({ error: `Webhook Error: ${err.message}` });
  }

  // New one-time purchases use a purchase-specific receipt, never the
  // customer-wide last-purchase pointer. Receipt writes are not a lock:
  // concurrent attempts may email twice, with identical signed claims.
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) &&
      event.data.object.mode === 'payment' &&
      event.data.object.metadata?.fulfillment_version === 'one_time_v1') {
    const session = event.data.object;
    try {
      const purchase = oneTimePurchase(session);
      if (!purchase) return res.status(200).json({ received: true, info: 'Unpaid session' });
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2 });
      const current = await stripe.checkout.sessions.retrieve(session.id);
      if (current.metadata?.fulfillment_v1_complete === 'true')
        return res.status(200).json({ received: true, info: 'Duplicate session' });
      const lines = await stripe.checkout.sessions.listLineItems(session.id, { limit: 2 });
      if (lines.has_more || lines.data.length !== 1 ||
          lines.data[0].price?.id !== purchase.priceId || lines.data[0].quantity !== 1)
        throw new Error('Purchased line items do not match the checkout snapshot');
      const { token, payload } = signLicensePayload(purchase.payload);
      await sendLicenseEmail(purchase.email, purchase.name, purchase.tier,
        token, purchase.seats, 3650, payload.edition, payload.exp, purchase.selfService);
      // A failed/ambiguous write returns 500. Retry can repeat the email but
      // derives exactly the same token from the original completed event.
      await stripe.checkout.sessions.update(session.id, { metadata: {
        fulfillment_v1_complete: 'true',
        ...issuanceRecord({ jti: payload.jti, edition: payload.edition,
          seats: payload.seats, exp: payload.exp, issuedAt: payload.iat }),
      } });
      return res.status(200).json({ received: true });
    } catch (err) {
      console.error('[Webhook] One-time fulfillment failed:', err.message);
      await sendFulfilmentAlert('one-time checkout delivery needs attention', {
        session_id: session.id, event_id: event.id, event_type: event.type,
      }, true);
      return res.status(500).json({ error: 'One-time fulfillment needs retry' });
    }
  }

  // Handle the checkout.session.completed event (initial payment confirm)
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    console.log(`[Webhook] Handling checkout.session.completed for ${session.id}`);

    try {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2 });

      const customer = session.customer ? await stripe.customers.retrieve(session.customer) : null;
      let subscriptionMetadata = {};
      if (session.subscription) {
        const sub = await stripe.subscriptions.retrieve(session.subscription);
        subscriptionMetadata = sub.metadata || {};
      }

      // 1. Recovery-Aware Idempotency Check with Stale Lock
      const fulfilledId = customer?.metadata?.last_fulfilled_session_id;
      const processingId = customer?.metadata?.last_processing_session_id;
      const processingAt = parseInt(customer?.metadata?.last_processing_session_at || '0', 10);
      const now = Math.floor(Date.now() / 1000);

      const idempotencyAction = checkIdempotency(session.id, fulfilledId, processingId, processingAt, now);
      if (idempotencyAction === 'skip_fulfilled') {
        console.log(`[Webhook] SKIP (fulfilled): session ${session.id} already delivered.`);
        return res.status(200).json({ received: true, info: 'Duplicate session' });
      }
      if (idempotencyAction === 'skip_concurrent') {
        console.log(`[Webhook] SKIP (recent processing): session ${session.id} is already in flight.`);
        return res.status(200).json({ received: true, info: 'Concurrent session' });
      }
      if (idempotencyAction === 'stale_recovery') {
        console.warn(`[Webhook] Stale recovery detected for session ${session.id}. Proceeding.`);
      }

      // Metadata Audit
      console.log('[Metadata Audit] Session:', JSON.stringify(session.metadata || {}));
      console.log('[Metadata Audit] Customer:', customer ? JSON.stringify(customer.metadata || {}) : '(null)');
      console.log('[Metadata Audit] Subscription:', JSON.stringify(subscriptionMetadata));

      const tier = resolveTier(session.metadata, customer?.metadata, subscriptionMetadata);

      const seatsRaw = session.metadata?.seats || customer?.metadata?.seats || subscriptionMetadata?.seats;
      const seats = resolveSeats(seatsRaw, tier);

      const customerEmail = session.customer_details?.email || session.customer_email || customer?.email;
      const customerName = session.customer_details?.name || customer?.name || '';
      const orgName = customerName || customerEmail || 'Customer';

      if (!customerEmail) {
        console.error('[Webhook] Permanent Error: No customer email found in session:', session.id);
        // Clear processing marker if it was set
        if (session.customer) {
          const freshCustomer = await stripe.customers.retrieve(session.customer);
          await stripe.customers.update(session.customer, {
            metadata: {
              ...freshCustomer.metadata,
              last_processing_session_id: '',
              last_processing_session_at: ''
            }
          });
        }
        await sendFulfilmentAlert('no customer email on session', {
          session: session.id,
          customer: session.customer || '(none)',
          tier: session.metadata?.tier || '(unset)',
        });
        return res.status(200).json({ received: true, warning: 'No email found' });
      }

      // 2. Mark as Processing (Timestamped)
      if (session.customer) {
        const freshCustomer = await stripe.customers.retrieve(session.customer);
        await stripe.customers.update(session.customer, {
          metadata: {
            ...freshCustomer.metadata,
            last_processing_session_id: session.id,
            last_processing_session_at: String(now)
          }
        });
      }

      // Fulfill if it's a one-time payment
      if (session.mode === 'payment') {
        const expiryDays = 3650;
        const edition = editionForTier(tier);
        const { token: licenseKey, payload: licencePayload } = generateLicenseKey(edition, orgName, seats, expiryDays, 0);

        console.log(`[Webhook] License generated. Sending email to ${customerEmail}...`);
        await sendLicenseEmail(customerEmail, customerName, tier, licenseKey, seats, expiryDays, edition);
        console.log(`[Webhook] SUCCESS: Email sent to ${customerEmail}.`);

        // 3. Final Fulfillment Mark (Atomic & Data-Safe Merge)
        if (session.customer) {
          const finalCustomerFetch = await stripe.customers.retrieve(session.customer);
          await stripe.customers.update(session.customer, {
            metadata: {
              ...finalCustomerFetch.metadata,
              last_fulfilled_session_id: session.id,
              last_processing_session_id: '',
              last_processing_session_at: '',
              ...issuanceRecord({
                jti: licencePayload.jti,
                edition,
                seats,
                exp: licencePayload.exp,
                issuedAt: licencePayload.iat,
                renewalCount: licencePayload.renewal_count,
                priorHistory: finalCustomerFetch.metadata?.licence_jti_history
              })
            }
          });
        }

        console.log(`[Webhook] SUCCESS: One-time license delivered via session.completed → ${customerEmail}`);
      } else if (session.mode === 'subscription' && session.subscription) {
        // Fulfill subscription initial license directly here.
        // Stripe's invoice.paid fires with invoice.subscription=null during checkout creation,
        // so we cannot reliably use invoice.paid for initial delivery.
        // session.subscription is always present here.
        const sub = await stripe.subscriptions.retrieve(session.subscription, { expand: ['items'] });
        const now2 = Math.floor(Date.now() / 1000);
        const expiryTimestamp = getSubscriptionPeriodEnd(sub);
        console.log(`[Webhook] Subscription period_end=${expiryTimestamp} (source: ${sub.current_period_end ? 'top-level' : sub.items?.data?.[0]?.current_period_end ? 'item-level' : 'computed'})`);
        const expiryDays = computeExpiryDays(expiryTimestamp, now2);
        const edition = editionForTier(tier);

        const { token: licenseKey, payload: licencePayload } = generateLicenseKey(edition, orgName, seats, expiryDays, 0);
        console.log(`[Webhook] Subscription license generated (${expiryDays} days). Sending to ${customerEmail}...`);
        await sendLicenseEmail(customerEmail, customerName, tier, licenseKey, seats, expiryDays, edition);

        if (session.customer) {
          const finalCustomerFetch = await stripe.customers.retrieve(session.customer);
          await stripe.customers.update(session.customer, {
            metadata: {
              ...finalCustomerFetch.metadata,
              last_fulfilled_session_id: session.id,
              last_processing_session_id: '',
              last_processing_session_at: '',
              ...issuanceRecord({
                jti: licencePayload.jti,
                edition,
                seats,
                exp: licencePayload.exp,
                issuedAt: licencePayload.iat,
                renewalCount: licencePayload.renewal_count,
                priorHistory: finalCustomerFetch.metadata?.licence_jti_history
              })
            }
          });
        }
        console.log(`[Webhook] SUCCESS: Subscription license delivered via session.completed → ${customerEmail}`);
      } else {
        console.log(`[Webhook] Session mode=${session.mode}, no subscription — no action taken.`);
        if (session.customer) {
          const finalCustomerFetch = await stripe.customers.retrieve(session.customer);
          await stripe.customers.update(session.customer, {
            metadata: {
              ...finalCustomerFetch.metadata,
              last_processing_session_id: '',
              last_processing_session_at: ''
            }
          });
        }
      }
    } catch (err) {
      console.error('[Webhook] ERROR in session.completed handler:', err);

      if (isTransientError(err)) {
        return res.status(500).json({ error: 'Transient failure, retrying...' });
      }

      // Permanent failure cleanup (Fresh re-fetch for safety)
      try {
        if (session.customer) {
          const stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
          const currentCustomer = await stripeClient.customers.retrieve(session.customer);
          await stripeClient.customers.update(session.customer, {
            metadata: {
              ...currentCustomer.metadata,
              last_processing_session_id: '',
              last_processing_session_at: ''
            }
          });
        }
      } catch (e) { console.error('Failed to clear processing marker:', e); }

      await sendFulfilmentAlert('checkout session', {
        session: session.id,
        customer: session.customer || '(none)',
        email: session.customer_details?.email || session.customer_email || '(unknown)',
        tier: session.metadata?.tier || '(unset)',
        seats: session.metadata?.seats || '(unset)',
        error: err && err.message,
      });

      return res.status(200).json({ received: true, error: 'Permanent failure' });
    }
  }

  // Handle subscription creation & renewals (invoice.paid)
  if (event.type === 'invoice.paid') {
    const invoice = event.data.object;

    // Stripe sometimes fires invoice.paid with invoice.subscription=null when the invoice is
    // created before the subscription is fully linked. Fall back to line items.
    const subscriptionId = invoice.subscription ||
      invoice.lines?.data?.find(line => line.subscription)?.subscription;

    console.log(`[Webhook] Handling invoice.paid for ${invoice.id}, reason: ${invoice.billing_reason}, subscription: ${subscriptionId} (invoice.subscription=${invoice.subscription})`);

    // Primary guard: must be tied to a subscription
    if (!subscriptionId) {
      console.log(`[Webhook] Skipping invoice.paid: No subscription ID found on invoice ${invoice.id} or its line items.`);
      return res.status(200).json({ received: true });
    }

    // Allow any billing_reason as long as we have a subscription
    const validReasons = ['subscription_create', 'subscription_cycle', 'subscription_update', 'subscription_threshold'];
    if (!validReasons.includes(invoice.billing_reason)) {
      console.log(`[Webhook] Note: Unusual billing_reason=${invoice.billing_reason} for subscription ${subscriptionId} — proceeding.`);
    }

    try {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2 });
      const [subscription, customer] = await Promise.all([
        stripe.subscriptions.retrieve(subscriptionId),
        invoice.customer ? stripe.customers.retrieve(invoice.customer) : Promise.resolve(null)
      ]);

      // 1. Recovery-Aware Idempotency Check with Stale Lock
      const fulfilledId = subscription?.metadata?.last_fulfilled_invoice_id;
      const processingId = subscription?.metadata?.last_processing_invoice_id;
      const processingAt = parseInt(subscription?.metadata?.last_processing_invoice_at || '0', 10);
      const now = Math.floor(Date.now() / 1000);

      const idempotencyAction = checkIdempotency(invoice.id, fulfilledId, processingId, processingAt, now);
      if (idempotencyAction === 'skip_fulfilled') {
        console.log(`[Webhook] SKIP (fulfilled): invoice ${invoice.id} already fulfilled.`);
        return res.status(200).json({ received: true, info: 'Duplicate invoice' });
      }
      if (idempotencyAction === 'skip_concurrent') {
        console.log(`[Webhook] SKIP (recent processing): invoice ${invoice.id} is already in flight.`);
        return res.status(200).json({ received: true, info: 'Concurrent invoice' });
      }
      if (idempotencyAction === 'stale_recovery') {
        console.warn(`[Webhook] Stale recovery detected for invoice ${invoice.id}. Proceeding.`);
      }

      // Metadata Audit for Invoices
      console.log('[Metadata Audit] Invoice:', JSON.stringify(invoice.metadata || {}));
      console.log('[Metadata Audit] Subscription:', JSON.stringify(subscription.metadata || {}));
      console.log('[Metadata Audit] Customer:', customer ? JSON.stringify(customer.metadata || {}) : '(null)');

      // Metadata extraction
      const tier = resolveTier(subscription.metadata, invoice.metadata, customer?.metadata);

      const seatsRaw = subscription.metadata?.seats || invoice.metadata?.seats || customer?.metadata?.seats;
      const seats = resolveSeats(seatsRaw, tier);

      const renewalParsed = parseInt(subscription.metadata?.renewal_count || '0', 10);
      const renewalCount = Number.isSafeInteger(renewalParsed) ? renewalParsed : 0;

      const orgName = subscription.metadata?.org || customer?.name || customer?.email || 'Customer';
      const customerEmail = invoice.customer_email || customer?.email;
      const customerName = invoice.customer_name || customer?.name || '';

      if (!customerEmail) {
        console.error('[Webhook] Permanent Error: No email for invoice:', invoice.id);
        // Clear processing marker
        const finalSubFetch = await stripe.subscriptions.retrieve(subscriptionId);
        await stripe.subscriptions.update(subscriptionId, {
          metadata: {
            ...finalSubFetch.metadata,
            last_processing_invoice_id: '',
            last_processing_invoice_at: ''
          }
        });
        return res.status(200).json({ received: true, error: 'No email found' });
      }

      // 2. Mark as Processing (Metadata Merge + Timestamp)
      const freshSubBefore = await stripe.subscriptions.retrieve(subscriptionId);
      await stripe.subscriptions.update(subscriptionId, {
        metadata: {
          ...freshSubBefore.metadata,
          last_processing_invoice_id: invoice.id,
          last_processing_invoice_at: String(now)
        }
      });

      // Calculate Expiry (Fresh re-fetch to ensure period_end is accurate)
      const subForExpiry = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['items'] });
      const expiryTimestamp = getSubscriptionPeriodEnd(subForExpiry);
      console.log(`[Webhook] invoice.paid period_end=${expiryTimestamp} (source: ${subForExpiry.current_period_end ? 'top-level' : subForExpiry.items?.data?.[0]?.current_period_end ? 'item-level' : 'computed'})`);
      const expiryDays = computeExpiryDays(expiryTimestamp, now);
      const edition = editionForTier(tier);

      // License keys & Email
      const { token: licenseKey, payload: licencePayload } = generateLicenseKey(edition, orgName, seats, expiryDays, renewalCount);
      await sendLicenseEmail(customerEmail, customerName, tier, licenseKey, seats, expiryDays, edition);

      // 3. Final atomic update: Marker + Renewal (Metadata Merge)
      const freshSubAfter = await stripe.subscriptions.retrieve(subscriptionId);

      const freshRenewalParsed = parseInt(freshSubAfter.metadata?.renewal_count || '0', 10);
      const freshRenewalCount = Number.isSafeInteger(freshRenewalParsed) ? freshRenewalParsed : 0;

      const updatedMetadata = {
        ...freshSubAfter.metadata,
        last_fulfilled_invoice_id: invoice.id,
        last_processing_invoice_id: '',
        last_processing_invoice_at: '',
        // Recorded on the subscription, not the customer: a renewal mints a new
        // key each cycle, and the history belongs with the thing that renews.
        ...issuanceRecord({
          jti: licencePayload.jti,
          edition,
          seats,
          exp: licencePayload.exp,
          issuedAt: licencePayload.iat,
          renewalCount: licencePayload.renewal_count,
          priorHistory: freshSubAfter.metadata?.licence_jti_history
        })
      };
      if (invoice.billing_reason === 'subscription_cycle') {
        updatedMetadata.renewal_count = String(freshRenewalCount + 1);
      }

      await stripe.subscriptions.update(subscriptionId, { metadata: updatedMetadata });

      console.log(`[Webhook] SUCCESS: Subscription fulfilled/renewed (${invoice.billing_reason}) → ${customerEmail}`);
    } catch (err) {
      console.error('[Webhook] ERROR in invoice.paid fulfillment:', err);

      if (isTransientError(err)) {
        return res.status(500).json({ error: 'Transient failure, retrying...' });
      }

      // Permanent failure cleanup (Fresh re-fetch for safety)
      try {
        if (subscriptionId) {
          const stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
          const freshSubCleanup = await stripeClient.subscriptions.retrieve(subscriptionId);
          await stripeClient.subscriptions.update(subscriptionId, {
            metadata: {
              ...freshSubCleanup.metadata,
              last_processing_invoice_id: '',
              last_processing_invoice_at: ''
            }
          });
        }
      } catch (e) { console.error('Failed to clear processing marker:', e); }

      await sendFulfilmentAlert('subscription renewal', {
        invoice: invoice.id,
        subscription: subscriptionId || '(none)',
        customer: invoice.customer || '(none)',
        email: invoice.customer_email || '(unknown)',
        error: err && err.message,
      });

      return res.status(200).json({ received: true, error: 'Permanent failure' });
    }
  }

  return res.status(200).json({ received: true });
}
