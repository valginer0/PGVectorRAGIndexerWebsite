/**
 * Automated content verification for client-facing website files.
 *
 * Replaces the manual visual-inspection checklist from the release plan.
 * No browser, no network — pure filesystem reads via Node `fs`.  Runs in < 1s.
 *
 * Checks:
 *   index.html : pricing, Smart Search card, test count, version, teams features
 *   demo.html  : feature cards, responsive CSS grid breakpoints
 */

import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

const index = readFileSync(resolve(root, 'index.html'), 'utf-8')
const demo  = readFileSync(resolve(root, 'demo.html'),  'utf-8')

// ── index.html ────────────────────────────────────────────────────────────────

describe('index.html — pricing', () => {
  it('annual Team offers are absent', () => {
    expect(index).not.toContain('data-annual="299"')
  })

  it('Team one-time price is $499', () => {
    expect(index).toContain('data-perpetual="499"')
  })

  it('annual Organization offers are absent', () => {
    expect(index).not.toContain('data-annual="799"')
  })

  it('Org one-time price is $1299', () => {
    expect(index).toContain('data-perpetual="1299"')
  })

  it('old Team price $199 is gone', () => {
    expect(index).not.toContain('data-annual="199"')
  })

  it('old Org price $599 is gone', () => {
    expect(index).not.toContain('data-annual="599"')
  })

  // Was: expect(index).toContain('$799'), which passed only because the
  // stacking FAQ spelled the price out in prose. That prose was a duplicate of
  // the card's own figure and has been removed, so the assertion now checks
  // the single place the price is declared.
  it('declares the Org price once, on the card', () => {
    expect(index).toContain('id="org-price"')
    expect(index).toContain('data-perpetual="1299"')
    expect((index.match(/data-perpetual="1299"/g) || []).length).toBe(1)
  })
})

describe('index.html — licence stacking is visible on the card', () => {
  // The FAQ always explained stacking, but the pricing card said "Up to 25
  // users" next to an Enterprise card offering "Unlimited users", so a
  // 60-user buyer read a ceiling and went looking for a salesperson.
  it('states the 25-user figure as per-licence, not as a ceiling', () => {
    expect(index).toContain('25 users per licence')
    expect(index).not.toContain('&#10003;</span> Up to 25 users')
  })

  it('does not sell "Unlimited users" as an Enterprise differentiator', () => {
    // Stacking already delivers it to any Organization buyer. Asserted against
    // the feature bullet specifically: a bare substring check also matches the
    // source comment explaining why the bullet went, which would fail for the
    // wrong reason.
    expect(index).not.toContain('&#10003;</span> Unlimited users')
  })

  it('shows the arithmetic on the card', () => {
    expect(index).toContain('id="seat-count"')
    expect(index).toContain('ORG_SEATS_PER_LICENCE = 25')
  })

  // The calculator emits something that reads like a quote, so a second copy
  // of the price could tell a buyer one number while Stripe charges another.
  // It must read the figure off the card, not carry its own.
  it('derives the price from the card instead of hardcoding a second copy', () => {
    expect(index).toContain('id="org-price"')
    expect(index).toMatch(/el\.dataset\[activeBilling\]/)
    expect(index).not.toMatch(/ORG_PRICE\s*=\s*\{/)
  })

  it('does not restate the stacking arithmetic in prose that can drift', () => {
    // The FAQ used to hardcode "50 users = 2 x $799/yr = $1,598/yr".
    expect(index).not.toContain('$1,598')
  })

  it('no longer tells 100+ user buyers that they must contact sales', () => {
    expect(index).not.toContain('Need 100+ users?')
    expect(index).toMatch(/including past 100 users/i)
  })

  it('tells the buyer what to do with several keys', () => {
    expect(index).toMatch(/load every key into your\s+server/i)
  })
})

describe('index.html — pricing cards match what the code enforces', () => {
  // The public plan lists also reflect the desktop edition gates in
  // PGVectorRAGIndexer/desktop_app/utils/edition.py.

  it('does not offer supported Enterprise sales', () => {
    expect(index).not.toContain('Purchase orders and invoicing')
    expect(index).not.toContain('Master service agreement')
    expect(index).not.toContain('Deployment engagement')
  })

  it('does not advertise path mapping or usage analytics as Organization-only', () => {
    const org = index.slice(index.indexOf('<!-- Organization -->'), index.indexOf('<!-- Pricing FAQ -->'))
    expect(org).not.toContain('Path mapping / virtual roots')
    expect(org).not.toContain('Advanced usage analytics')
  })

  it('lists the genuinely gated capabilities on Team, where they are enforced', () => {
    const team = index.slice(index.indexOf('<!-- Team -->'), index.indexOf('<!-- Organization -->'))
    expect(team).toContain('Users, roles and permissions')
    expect(team).toContain('Activity and audit log')
    expect(team).toContain('Data retention policies')
  })

  it('keeps folder-scoped search in Community without scheduled indexing or path mapping', () => {
    const community = index.slice(index.indexOf('<!-- Community (Free) -->'), index.indexOf('<!-- Team -->'))
    const features = community.match(/<ul class="pricing-features">([\s\S]*?)<\/ul>/)?.[1]
    expect(features).toContain('Folder-scoped search')
    expect(features).not.toMatch(/scheduled[^<]*indexing|path mapping/i)
  })

  it('lists scheduled indexing and path mapping in Team', () => {
    const team = index.slice(index.indexOf('<!-- Team -->'), index.indexOf('<!-- Organization -->'))
    const features = team.match(/<ul class="pricing-features">([\s\S]*?)<\/ul>/)?.[1]
    expect(features).toContain('Scheduled automatic indexing')
    expect(features).toContain('Path mapping')
  })
})

describe('index.html — features', () => {
  it('feature card says Smart Search, not Hybrid Search', () => {
    expect(index).toContain('Smart Search')
  })

  it('test count is 2,000+', () => {
    expect(index).toMatch(/2[,.]?000\+/)
  })

  it('does not understate the suite with the old 1,500+ figure', () => {
    expect(index).not.toMatch(/1[,.]?500\+/)
  })

  it('keeps unsupported identity features out of public HTML', () => {
    const claims = /\b(?:sso|saml|scim|okta)\b|\bsingle[\s-]+sign[\s-]+on\b/i
    for (const dir of [root, resolve(root, 'public')]) {
      for (const file of readdirSync(dir).filter(name => name.endsWith('.html'))) {
        expect(readFileSync(resolve(dir, file), 'utf-8'), file).not.toMatch(claims)
      }
    }
  })

  it('teams section includes per-user document visibility', () => {
    expect(index).toContain('Per-user document visibility')
  })

  it('keeps supported Admin Console and demo team capabilities', () => {
    expect(index).toContain('Admin Console: license management and API keys')
    expect(demo).toContain('Deploy on a shared server')
    expect(demo).toMatch(/RBAC, audit logs, and\s+per-user document visibility/)
  })
})

// v2.17.0 turned API-key auth on by default, with loopback exempt. Every page
// path that sells reaching the server from another machine has to say a key is
// involved, or the first thing a visitor meets is an unexplained 401.
describe('index.html — remote access needs an API key', () => {
  it('teams section says remote clients authenticate with an API key', () => {
    expect(index).toMatch(/Remote clients authenticate with an API key/)
  })

  it('the NAS / home-server use case mentions the key', () => {
    expect(index).toMatch(/Devices other than the server itself connect with an API key/)
  })

  it('the localhost-vs-LAN note says LAN connections require a key', () => {
    expect(index).toMatch(/connections from other machines require an API key/)
  })

  it('does not still claim LAN binding needs no setup beyond binding', () => {
    expect(index).not.toMatch(/You can optionally bind to your LAN for home server or\s+team deployments\./)
  })
})

describe('index.html — metadata', () => {
  it('footer version matches package.json', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf-8'))
    expect(index).toContain(`Version ${pkg.version}`)
  })

  it('contact email is hello@ragvault.net', () => {
    expect(index).toContain('hello@ragvault.net')
  })

  it('old personal email is absent', () => {
    expect(index).not.toContain('valginer0@gmail.com')
  })

  it('Windows installer link is .msi', () => {
    expect(index).toContain('PGVectorRAGIndexer.msi')
  })

  it('old .exe installer link is absent', () => {
    expect(index).not.toContain('PGVectorRAGIndexer-Setup.exe')
  })

  it('installer URL is a GitHub releases download link', () => {
    expect(index).toMatch(/releases\/download\/v[\d.]+\/PGVectorRAGIndexer\.msi/)
  })

  it('newsletter signup (Kit) is removed', () => {
    expect(index).not.toMatch(/kit\.com|convertkit|email-signup|newsletter/i)
  })
})

// ── demo.html ─────────────────────────────────────────────────────────────────

describe('demo.html — feature cards', () => {
  it('has "Built for Teams" card', () => {
    expect(demo).toContain('Built for Teams')
  })

  it('has "License Stacking" card', () => {
    expect(demo).toContain('License Stacking')
  })

  it('has "100% Private" card', () => {
    expect(demo).toContain('100% Private')
  })
})

describe('demo.html — responsive layout', () => {
  it('feature grid uses 3-column layout', () => {
    expect(demo).toContain('1fr 1fr 1fr')
  })

  it('has 800px tablet breakpoint', () => {
    expect(demo).toContain('max-width: 800px')
  })

  it('has 500px mobile breakpoint', () => {
    expect(demo).toContain('max-width: 500px')
  })
})

describe('demo.html — metadata', () => {
  // The hosted demo (Render + Neon) was replaced by a recorded walkthrough.
  // Assert that, so a future reviewer doesn't "fix" this by re-adding a
  // cloud backend link to a page selling local-only search.
  it('shows recorded videos, not a hosted backend', () => {
    expect(demo).not.toContain('onrender.com')
  })
})

// What is really on screen in the videos is checked by tools/demo/check_demo.py,
// in the "demo videos" job of content-checks.yml.
describe('demo.html — videos', () => {
  const plan = JSON.parse(readFileSync(resolve(root, 'tools/demo/manifest.json'), 'utf-8'))

  it('shows every video in the plan, and no other', () => {
    const shown = [...demo.matchAll(/<source src="\/([^"]+\.mp4)"/g)].map((m) => m[1])
    expect(shown.sort()).toEqual(Object.values(plan.videos).map((v) => v.file).sort())
    for (const file of shown) {
      expect(existsSync(resolve(root, 'public', file))).toBe(true)
      const poster = file.replace('.mp4', '.jpg')
      expect(demo).toContain(`poster="/${poster}"`)
      expect(existsSync(resolve(root, 'public', poster))).toBe(true)
    }
  })

  it('plans a chapter of the tour for every tab, Organization included', () => {
    expect(plan.tabs.filter((t) => !t.includes(':'))).toEqual(
      ['Upload', 'Search', 'Documents', 'Recent', 'Health', 'Folders', 'Manage', 'Settings'])
    expect(plan.tabs.filter((t) => t.startsWith('Organization: '))).toHaveLength(8)
    const chapters = plan.videos.tour.chapters.map((c) => c.tab)
    for (const tab of plan.tabs) expect(chapters).toContain(tab)
  })

  it('only quotes questions that a video asks', () => {
    const quoted = [...demo.matchAll(/query-chip">"([^"]+)"/g)].map((m) => m[1])
    expect(quoted.length).toBeGreaterThan(0)
    const asked = Object.values(plan.videos).flatMap((v) => v.chapters).flatMap((c) => c.shows)
    for (const q of quoted) expect(asked).toContain(q)
  })
})

describe('approved self-service offer', () => {
  it('states the term, update rights, exclusions, refund and preserved customer terms', () => {
    for (const text of ['Team Self-Service', 'Organization Self-Service', '3,650-day',
      'including major versions', 'no technical support', 'within 14 days of payment',
      'Existing customers keep their original purchase terms'])
      expect(index).toContain(text)
    expect(index).not.toContain('30-minute onboarding')
    expect(index).not.toContain('Business-day email support')
    expect(index).not.toContain('id="billing-toggle"')
  })
  it('links explicit acceptance to versioned terms and the separate checkout', () => {
    expect(index).toContain('id="self-service-terms"')
    expect(index).toContain('/api/self-service-checkout')
    expect(index).toContain('/self-service-terms-2026-11-18.html')
    const terms = readFileSync(resolve(root, 'public/self-service-terms-2026-11-18.html'), 'utf-8')
    expect(terms).toContain('2026-11-18')
    expect(terms).toContain('cannot be disabled remotely')
  })
})

describe('restored commercial protections', () => {
  it('preserves warranty disclaimer, liability exclusion, Florida law and refund promise', () => {
    const terms = readFileSync(resolve(root, 'public/self-service-terms-2026-11-18.html'), 'utf-8')
    for (const clause of ['Warranty disclaimer', '&quot;AS IS&quot;', 'MERCHANTABILITY',
      'Limitation of liability', 'CONSEQUENTIAL DAMAGES', 'State of Florida',
      'full-refund promise stated above', 'Quote/invoice requests: email'])
      expect(terms).toContain(clause)
    expect(index).toContain('Quote/invoice requests: email')
  })
})


describe('campaign attribution wiring', () => {
  const main = readFileSync(resolve(root, 'src/main.js'), 'utf-8')
  it('uses bounded source labels, session storage, and independent Cloudflare analytics', () => {
    for (const source of ['sourceforge', 'selfhst', 'launchonit', 'producthunt', 'alternativeto'])
      expect(main).toContain(source)
    expect(main).toContain("sessionStorage.setItem('ragvault_acquisition_source'")
    expect(main).not.toContain("/_vercel/insights/script.js")
    const beacon = 'https://static.cloudflareinsights.com/beacon.min.js'
    const token = 'f5915a2b6b694ce7b26a6680f5dd26bb'
    for (const page of [index, demo]) {
      expect(page.split(beacon).length - 1).toBe(1)
      expect(page).toContain('data-cf-beacon=')
      expect(page).toContain(token)
    }
    expect(demo).not.toContain('No cloud uploads, no accounts, no tracking')
    expect(index).toContain('checkoutAcquisitionSource()')
    expect(index).toContain('This website counts page views without cookies')
    expect(index).toContain('Your documents never leave your computer.')
    expect(index).toContain('referral channel may be saved with their Stripe Checkout record')
    expect(index).toContain('anonymous usage analytics, disabled by default')
    expect(index).not.toContain('No tracking, no accounts, no obligations')
    expect(index).not.toContain('This website does not collect personal information.')
  })
})

describe('new customer path', () => {
  it('does not promise an install time that a first install cannot meet', () => {
    expect(index + demo).not.toMatch(/under 2 minutes/i)
    expect(index).toContain('Needs Docker.')
  })

  it('addresses used by the released app and installer reach the right page', () => {
    const { redirects } = JSON.parse(readFileSync(resolve(root, 'vercel.json'), 'utf-8'))
    const target = Object.fromEntries(redirects.map((r) => [r.source, r.destination]))
    expect(target['/pricing']).toBe('/#pricing')
    expect(target['/enable-virtualization']).toBe('/enable-virtualization.html')
  })
})
