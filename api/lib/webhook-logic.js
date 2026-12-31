// Pure business logic extracted from webhook.js for testability.
// No external dependencies — no Stripe, no SMTP, no crypto, no env vars.

/**
 * Normalize tier shorthand: 'org' → 'organization', everything else passthrough.
 */
export function normalizeTier(rawTier) {
  // Lowercased and trimmed because tiers also arrive as hand-entered Stripe
  // metadata during manual Enterprise fulfilment, where 'Organization' is at
  // least as likely as 'organization'. Case used to fall through to the
  // default and silently under-provision.
  const raw = typeof rawTier === 'string' ? rawTier.trim().toLowerCase() : rawTier;
  return raw === 'org' ? 'organization' : raw;
}

/**
 * Resolve tier from multiple metadata sources (session, customer, subscription).
 * Falls back to 'team' if none found.
 */
export function resolveTier(sessionMeta, customerMeta, subscriptionMeta) {
  const raw = sessionMeta?.tier || customerMeta?.tier || subscriptionMeta?.tier || 'team';
  return normalizeTier(raw);
}

/**
 * Maximum seats each self-serve tier is entitled to.
 *
 * These are the numbers the pricing page sells and the only ones a paid
 * checkout may mint. Larger deployments stack multiple Organization licences
 * (see docs/LARGE_ORG_LICENSING.md) rather than inflating a single key.
 */
export const TIER_SEAT_LIMITS = Object.freeze({
  team: 5,
  organization: 25,
  // Enterprise is not self-serve: it is quoted, then fulfilled by hand by
  // setting Stripe metadata. It still needs an entry here, because without one
  // a 100-seat Enterprise deal silently minted a 5-seat licence — a valid,
  // signed, wrong licence, which is worse than an error. 500 is the negotiated
  // ceiling, matching the outer bound the code allowed before seats were
  // capped by tier.
  enterprise: 500,
});

/**
 * The `edition` claim to put in a licence for a given commercial tier.
 *
 * These are not the same vocabulary. The product recognizes exactly three
 * editions — license.py rejects anything else outright with
 * "Invalid edition in license key" — while the pricing page sells four tiers.
 * Enterprise is a commercial tier, not an edition: everything it advertises
 * (SSO/SAML, RBAC, retention policies) ships in the Organization edition.
 *
 * Minting `edition: 'enterprise'` therefore produces a correctly signed key
 * that the server refuses to load, so the buyer gets an email containing a
 * licence that cannot work.
 */
export function editionForTier(tier) {
  const normalized = normalizeTier(tier);
  if (normalized === 'enterprise') return 'organization';
  return normalized;
}

/**
 * Seats a tier is entitled to, or undefined if the tier is not recognized.
 */
export function maxSeatsForTier(tier) {
  return TIER_SEAT_LIMITS[normalizeTier(tier)];
}

/**
 * Resolve the seat count for a licence, capped by what the tier actually buys.
 *
 * The raw value originates in the browser and travels through Stripe metadata,
 * so it is attacker-controlled at both ends. It previously was clamped only to
 * [1, 500] with no reference to the tier, which meant a crafted
 * `POST /api/checkout {tier:'team', seats:500}` paid the $299 Team price and
 * minted a 500-seat licence. Cap against the tier, here and at the call site
 * that builds the checkout session — never trust the round trip.
 */
export function resolveSeats(seatsRaw, tier) {
  const limit = maxSeatsForTier(tier);
  if (limit === undefined) {
    // Never guess an entitlement. Falling back to the smallest tier would
    // email a correctly-signed licence carrying the wrong number, and the
    // buyer would have no way to tell. Both webhook call sites run inside a
    // try that logs a permanent failure and returns 200, so this surfaces the
    // mistake without triggering endless Stripe retries.
    throw new Error(
      `Unknown tier "${tier}" — refusing to guess a seat entitlement. ` +
      `Known tiers: ${Object.keys(TIER_SEAT_LIMITS).join(', ')}.`
    );
  }
  const parsed = parseInt(seatsRaw, 10);
  if (Number.isSafeInteger(parsed)) {
    return Math.min(limit, Math.max(1, parsed));
  }
  return limit;
}

/**
 * Validate `days` for license generation.
 * Returns a finite positive number (≥ 1), or 90 as fallback.
 */
export function validateDays(days) {
  const n = Number(days);
  return Number.isFinite(n) && n >= 1 ? n : 90;
}

/**
 * Extract current_period_end from a Stripe subscription object.
 * Newer Stripe API versions (2024+) moved this field from the subscription
 * top-level to the subscription *item* level.
 *
 * @param {object} sub - Stripe subscription object (or partial mock)
 * @returns {number|undefined} Unix timestamp or undefined
 */
export function getSubscriptionPeriodEnd(sub) {
  if (sub.current_period_end) return sub.current_period_end;
  const itemEnd = sub.items?.data?.[0]?.current_period_end;
  if (itemEnd) return itemEnd;
  if (sub.billing_cycle_anchor && sub.plan?.interval === 'year') {
    const years = sub.plan.interval_count || 1;
    return sub.billing_cycle_anchor + (years * 365.25 * 86400);
  }
  return undefined;
}

/**
 * Compute expiry days from a period-end timestamp relative to `now`.
 * Returns at least 1 day.
 */
export function computeExpiryDays(periodEndTimestamp, nowTimestamp) {
  return Math.max(1, Math.ceil((periodEndTimestamp - nowTimestamp) / 86400));
}

/**
 * Idempotency check result.
 * @typedef {'proceed' | 'skip_fulfilled' | 'skip_concurrent' | 'stale_recovery'} IdempotencyAction
 */

/**
 * Determine whether to proceed, skip, or recover based on idempotency markers.
 *
 * @param {string} currentId - The session/invoice ID being processed
 * @param {string|undefined} fulfilledId - Last fulfilled session/invoice ID
 * @param {string|undefined} processingId - Last processing session/invoice ID
 * @param {number} processingAt - Unix timestamp when processing started
 * @param {number} now - Current unix timestamp
 * @param {number} [staleSecs=300] - Seconds after which a processing lock is considered stale
 * @returns {IdempotencyAction}
 */
export function checkIdempotency(currentId, fulfilledId, processingId, processingAt, now, staleSecs = 300) {
  if (fulfilledId === currentId) return 'skip_fulfilled';
  if (processingId === currentId) {
    const diff = now - processingAt;
    if (diff < staleSecs) return 'skip_concurrent';
    return 'stale_recovery';
  }
  return 'proceed';
}

/**
 * Classify an error as transient (should retry) or permanent.
 */
export function isTransientError(err) {
  const transientTypes = ['StripeRateLimitError', 'StripeAPIError', 'StripeConnectionError'];
  if (transientTypes.includes(err.type)) return true;
  if (err.responseCode || err.command || err.response || err.code === 'ETIMEDOUT') return true;
  if (['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT'].includes(err.code) || err.syscall === 'connect') return true;
  if (err.message?.includes('SMTP')) return true;
  return false;
}

/**
 * How many past `jti` values to keep in the issuance history.
 *
 * Stripe caps a metadata value at 500 characters. A UUID is 36, so with single
 * space separators 13 would fit; 10 leaves room to spare and still covers more
 * renewal cycles than any subscription has had.
 */
export const JTI_HISTORY_LIMIT = 10;

/**
 * The metadata that records a licence we just issued.
 *
 * This exists because nothing used to persist an issued key. The webhook minted
 * a `jti`, signed it into the licence, emailed it, and dropped it — the one
 * claim the client actually checks for revocation (`license.py:389` reads it as
 * `key_id` and queries `?kid=<jti>`) was the one field never written down, and
 * never even logged. So a leaked key could not be identified, let alone
 * revoked: you could not tell whose it was or whether you had issued it.
 *
 * Recording is the half that cannot be retrofitted. A revocation endpoint can
 * be built at any time and it will work on every key ever issued, because the
 * handle is in the key itself. A key issued before recording exists has no
 * handle anywhere we control, and nothing later can give it one. That asymmetry
 * is why this lands before the first paid key ships rather than with the
 * endpoint.
 *
 * Returns only fields to merge into an existing metadata object; the caller
 * spreads the current metadata first so nothing is clobbered.
 */
export function issuanceRecord({ jti, edition, seats, exp, issuedAt, renewalCount = 0, priorHistory = '' }) {
  if (!jti) return {};

  const prior = String(priorHistory || '')
    .split(/\s+/)
    .filter(Boolean)
    .filter((id) => id !== jti);

  return {
    licence_jti: jti,
    licence_edition: String(edition || ''),
    licence_seats: String(seats ?? ''),
    licence_issued_at: new Date(issuedAt * 1000).toISOString(),
    licence_expires_at: new Date(exp * 1000).toISOString(),
    licence_renewal_count: String(renewalCount),
    licence_jti_history: [jti, ...prior].slice(0, JTI_HISTORY_LIMIT).join(' '),
  };
}

// EXP-001 v1: claims come only from the signed completed Checkout snapshot.
// Never substitute current customer, product, or subscription metadata.
export function oneTimePurchase(session) {
  if (session.mode !== 'payment' || session.metadata?.fulfillment_version !== 'one_time_v1')
    throw new Error('Unsupported one-time fulfillment contract');
  // A 100% promotion code completes checkout with nothing to pay.
  if (!['paid', 'no_payment_required'].includes(session.payment_status)) return null;
  const { tier, seats: rawSeats, purchase_price_id: priceId } = session.metadata;
  const selfService = session.metadata.offer_family === 'self_service';
  if (session.metadata.offer_family && !selfService)
    throw new Error('Unknown purchase offer');
  if (selfService && (session.metadata.offer_version !== SELF_SERVICE_VERSION ||
      session.metadata.terms_accepted !== SELF_SERVICE_VERSION ||
      session.consent?.terms_of_service !== 'accepted' ||
      Number(rawSeats) !== SELF_SERVICE_OFFERS[tier]?.seats))
    throw new Error('Invalid self-service terms acceptance');
  const seats = Number(rawSeats);
  if (!['team', 'organization'].includes(tier) ||
      !Number.isSafeInteger(seats) || seats < 1 || seats > TIER_SEAT_LIMITS[tier] ||
      typeof priceId !== 'string' || !priceId.startsWith('price_') ||
      typeof session.id !== 'string' || !session.id.startsWith('cs_') ||
      !Number.isSafeInteger(session.created) || session.created <= 0)
    throw new Error('Invalid one-time purchase snapshot');
  const email = session.customer_details?.email;
  const name = session.customer_details?.name || '';
  if (typeof email !== 'string' || !email.includes('@'))
    throw new Error('Missing purchase email');
  return {
    tier, seats, priceId, email, name, selfService,
    payload: {
      edition: tier, org: name || email, seats,
      iat: session.created, exp: session.created + 3650 * 86400,
      jti: 'checkout:' + session.id, renewal_count: 0,
    },
  };
}

// Preview delivery is opt-in and restricted to exactly one owner address.
export function assertPreviewEmail(message, env) {
  if (env.VERCEL_ENV !== 'preview') return;
  const allowed = env.PREVIEW_EMAIL_RECIPIENT;
  if (!env.STRIPE_SECRET_KEY?.startsWith('sk_test_') ||
      typeof allowed !== 'string' || !allowed.includes('@') ||
      message.to !== allowed || message.cc || message.bcc)
    throw new Error('Preview email recipient or test-mode restriction failed');
}

// A version identifies the terms accepted at purchase; never rewrite published terms.
export const SELF_SERVICE_VERSION = '2026-11-18';
export const SELF_SERVICE_OFFERS = Object.freeze({
  team: Object.freeze({ seats: 5, amount: 49900, lookupKey: 'team_self_service_20261118',
    priceEnv: 'STRIPE_PRICE_TEAM_SELF_SERVICE' }),
  organization: Object.freeze({ seats: 25, amount: 129900, lookupKey: 'org_self_service_20261118',
    priceEnv: 'STRIPE_PRICE_ORG_SELF_SERVICE' }),
});
export function selfServicePriceMatches(price, tier) {
  const offer = SELF_SERVICE_OFFERS[tier];
  return Boolean(offer && price?.active && !price.recurring &&
    price.currency === 'usd' && price.unit_amount === offer.amount &&
    price.metadata?.offer_family === 'self_service' &&
    price.metadata?.offer_version === SELF_SERVICE_VERSION &&
    price.metadata?.tier === tier);
}
