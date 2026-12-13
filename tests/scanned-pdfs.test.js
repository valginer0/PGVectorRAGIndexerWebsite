import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const path = '/search-scanned-pdfs-offline'
const entry = path.slice(1) + '.html'
const canonical = 'https://www.ragvault.net' + path
const page = read(entry)

describe('scanned PDF landing page', () => {
  it('publishes discoverable metadata and the existing analytics beacon', () => {
    expect(page).toContain('<title>Search Scanned PDFs Offline with OCR | RagVault</title>')
    expect(page).toContain('<link rel="canonical" href="' + canonical + '">')
    expect(page).toContain('<meta property="og:url" content="' + canonical + '">')
    expect(read('public/sitemap.xml')).toContain('<loc>' + canonical + '</loc>')
    const beacon = /https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js' data-cf-beacon='[^']+'/
    expect(page.match(beacon)?.[0]).toBe(read('index.html').match(beacon)?.[0])
    expect(page).toMatch(beacon)
  })

  it('links between the home page, evaluation, walkthrough and pricing', () => {
    const home = read('index.html')
    expect(home).toContain('href="' + path + '">See how to search scanned PDFs offline</a>')
    for (const [id, href] of [['download-section', '/#download-section'], ['pricing', '/#pricing']]) {
      expect(home).toContain('id="' + id + '"')
      expect(page).toContain('href="' + href + '"')
    }
    expect(page).toContain('href="/demo.html">Watch the recorded walkthrough</a>')
  })

  it('emits all three entry pages in the Vite build', async () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const result = await build({ root, base: '/', logLevel: 'silent', build: { write: false } })
    const assets = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output)
    expect(assets.map(asset => asset.fileName)).toEqual(expect.arrayContaining(['index.html', 'demo.html', entry]))
    const landing = assets.find(asset => asset.fileName === entry)
    expect(landing.source).toContain('<link rel="canonical" href="' + canonical + '">')
  })

  it('puts the clean URL rewrite before the fallback and leaves the API rewrite first', () => {
    const { rewrites } = JSON.parse(read('vercel.json'))
    const destination = (pathname) => {
      const rule = rewrites.find(({ source }) => new RegExp('^' + source + '$').test(pathname))
      return pathname.replace(new RegExp('^' + rule.source + '$'), rule.destination)
    }
    expect(destination(path)).toBe('/' + entry)
    expect(destination('/')).toBe('/index.html')
    for (const endpoint of ['/api/checkout', '/api/self-service-checkout', '/api/webhook']) {
      expect(destination(endpoint)).toBe(endpoint)
    }
  })
})
