'use strict';

const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const TIMEOUT_MS = 4000;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;
const CACHE_SIZE = 500;
const CACHE_TTL_MS = 60 * 60 * 1000;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/i;

/** First http(s) link in a message, without trailing punctuation. */
function findUrl(text) {
  const match = typeof text === 'string' ? text.match(URL_PATTERN) : null;
  return match ? match[0].replace(/[.,!?;:)\]]+$/, '') : null;
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

const PRIVATE_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

/**
 * True for loopback, private, link-local and other non-public addresses.
 * The server must never fetch these on a user's behalf.
 */
function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return PRIVATE_V4.some(([base, mask]) => (n & mask) === (base & mask));
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (lower === '::' || lower === '::1') return true;
    return /^(fc|fd|fe[89ab]|ff)/.test(lower) || lower.startsWith('64:ff9b:') || lower.startsWith('2001:db8');
  }
  return true;
}

/** A DNS lookup that refuses to hand back non-public addresses. */
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
      return callback(Object.assign(new Error(`Refusing to fetch non-public address for ${hostname}`), { code: 'EBLOCKED' }));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/**
 * Fetches a page's HTML for a preview, refusing private addresses at every
 * hop (including redirects), and capping time and size.
 */
function fetchHtml(rawUrl, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(rawUrl); } catch { return reject(new Error('Bad URL')); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject(new Error('Unsupported protocol'));
    if (url.port && url.port !== '80' && url.port !== '443') return reject(new Error('Unsupported port'));
    // IP literals skip DNS, so check them directly.
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivateAddress(host)) return reject(new Error('Refusing private address'));

    const client = url.protocol === 'https:' ? https : http;
    const req = client.get(url, {
      lookup: publicLookup,
      timeout: TIMEOUT_MS,
      headers: { 'User-Agent': 'PopUpChat-LinkPreview/1.0', Accept: 'text/html' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        return resolve(fetchHtml(new URL(res.headers.location, url).href, redirectsLeft - 1));
      }
      if (res.statusCode !== 200 || !/text\/html/i.test(res.headers['content-type'] ?? '')) {
        res.resume();
        return reject(new Error(`Not an HTML page (${res.statusCode})`));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        chunks.push(chunk);
        // The <head> is all we need; stop once we have enough.
        if (size >= MAX_HTML_BYTES) res.destroy();
      });
      const finish = () => resolve({ html: Buffer.concat(chunks).toString('utf8'), url: url.href });
      res.on('end', finish);
      res.on('close', finish);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
  });
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function clean(text, max) {
  if (!text) return '';
  const value = decodeEntities(text).replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Pulls title, description, image and site name out of a page's HTML. */
function parsePreview(html, pageUrl) {
  const meta = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const content = tag.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1] ?? tag.match(/\bcontent\s*=\s*'([^']*)'/i)?.[1];
    if (key && content !== undefined && !(key in meta)) meta[key] = content;
  }
  const title = clean(meta['og:title'] || meta['twitter:title'] || html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1], 120);
  if (!title) return null;

  let image = null;
  const rawImage = meta['og:image'] || meta['twitter:image'];
  if (rawImage) {
    try {
      const resolved = new URL(decodeEntities(rawImage), pageUrl);
      // Only https images, so the page never loads mixed or local content.
      if (resolved.protocol === 'https:') image = resolved.href;
    } catch { /* ignore a malformed image URL */ }
  }

  return {
    url: pageUrl,
    title,
    description: clean(meta['og:description'] || meta['twitter:description'] || meta.description, 200),
    site: clean(meta['og:site_name'], 60) || new URL(pageUrl).hostname.replace(/^www\./, ''),
    image,
  };
}

/**
 * Builds a cached previewer. `fetchPage(url)` resolves to { html, url } and
 * can be swapped out in tests. Failures are cached as null so a dead link
 * isn't fetched over and over.
 */
function createPreviewer({ fetchPage = fetchHtml, now = Date.now } = {}) {
  const cache = new Map();

  return async function preview(url) {
    const hit = cache.get(url);
    if (hit && now() - hit.at < CACHE_TTL_MS) return hit.value;
    let value = null;
    try {
      const page = await fetchPage(url);
      value = parsePreview(page.html, page.url);
    } catch {
      value = null;
    }
    cache.delete(url);
    cache.set(url, { value, at: now() });
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
    return value;
  };
}

module.exports = { createPreviewer, fetchHtml, findUrl, isPrivateAddress, parsePreview };
