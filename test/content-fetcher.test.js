const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ContentFetcher = require('../src/content-fetcher');

const VIDEOS_CACHE = 'last-known-videos.json';
const POSTS_CACHE = 'last-known-posts.json';

// Silences logs and records every cache file that the fetcher renames into place.
function quietWithWriteLog(t) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const writes = [];
  t.mock.method(fs, 'writeFileSync', () => {});
  t.mock.method(fs, 'renameSync', (from, to) => writes.push(path.basename(to)));
  return writes;
}

// Serves the given content for a cache file name and reads everything else normally.
function mockCacheFile(t, name, content) {
  const originalExists = fs.existsSync;
  const originalRead = fs.readFileSync;
  t.mock.method(fs, 'existsSync', file => file.endsWith(name) || originalExists(file));
  t.mock.method(fs, 'readFileSync', (file, ...rest) =>
    file.endsWith(name) ? content : originalRead(file, ...rest));
}

function rssXml(items) {
  const entries = items.map(item => `<item>
      <title>${item.title}</title>
      <link>${item.link}</link>
      <pubDate>${item.pubDate}</pubDate>
      <media:thumbnail url="${item.thumbnail}"/>
    </item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel><title>Blog</title><link>https://example.test</link><description>d</description>${entries}</channel>
</rss>`;
}

const POST = {
  title: 'Post uno',
  link: 'https://example.test/post-uno/',
  pubDate: 'Wed, 10 Dec 2025 10:00:00 GMT',
  thumbnail: 'https://example.test/uno.jpg'
};

function mockFetch(t, responder) {
  t.mock.method(globalThis, 'fetch', async url => {
    const { status = 200, body = '' } = responder(url);
    return { ok: status < 400, status, text: async () => body };
  });
}

test('YouTube: a valid live feed is used and saved to the cache', async t => {
  const writes = quietWithWriteLog(t);
  const fetcher = new ContentFetcher({ readCache: false });
  t.mock.method(fetcher.parser, 'parseURL', async () => ({
    items: [{ title: 'Vídeo nuevo', link: 'https://www.youtube.com/watch?v=abc123xyz00', pubDate: '2026-08-19T10:00:00Z', 'yt:videoId': 'abc123xyz00' }]
  }));

  const result = await fetcher.getYouTubeVideos();

  assert.equal(result.source, 'live');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].thumbnail, 'https://img.youtube.com/vi/abc123xyz00/mqdefault.jpg');
  assert.deepEqual(writes, [VIDEOS_CACHE]);
});

test('YouTube: a feed without usable entries keeps the cache untouched', async t => {
  const writes = quietWithWriteLog(t);
  mockCacheFile(t, VIDEOS_CACHE, JSON.stringify([{ title: 'En caché', link: 'https://youtu.be/cached000001' }]));
  const fetcher = new ContentFetcher();
  t.mock.method(fetcher.parser, 'parseURL', async () => ({
    items: [{ title: 'Undated video', link: 'https://youtu.be/undated0001' }]
  }));

  const result = await fetcher.getYouTubeVideos();

  assert.equal(result.source, 'cache');
  assert.equal(result.items[0].title, 'En caché');
  assert.deepEqual(writes, []);
});

test('YouTube: a malformed feed and a malformed cache yield no data and no writes', async t => {
  const writes = quietWithWriteLog(t);
  mockCacheFile(t, VIDEOS_CACHE, '[{"title": "roto"');
  const fetcher = new ContentFetcher();
  t.mock.method(fetcher.parser, 'parseURL', async () => {
    throw new Error('Feed not recognized as RSS 1 or 2.');
  });

  const result = await fetcher.getYouTubeVideos();

  assert.equal(result.source, 'none');
  assert.equal(result.items, null);
  assert.match(result.reason, /Feed not recognized/);
  assert.deepEqual(writes, []);
});

test('Blog: a malformed first feed is skipped in favour of the next valid one', async t => {
  const writes = quietWithWriteLog(t);
  const requested = [];
  mockFetch(t, url => {
    requested.push(url);
    if (url.endsWith('/feed/')) {
      return { body: '<html><body>Mantenimiento</body></html>' };
    }
    if (url.endsWith('/rss/')) {
      return { body: rssXml([POST]) };
    }
    return { status: 404 };
  });
  const fetcher = new ContentFetcher({ readCache: false });

  const result = await fetcher.getBlogPosts('https://example.test');

  assert.equal(result.source, 'live');
  assert.equal(result.items[0].title, 'Post uno');
  assert.deepEqual(requested, ['https://example.test/feed/', 'https://example.test/rss/']);
  assert.deepEqual(writes, [POSTS_CACHE]);
});

test('Blog: feeds without items count as failures and keep the cache', async t => {
  const writes = quietWithWriteLog(t);
  mockCacheFile(t, POSTS_CACHE, JSON.stringify([{ title: 'Cacheado', link: 'https://example.test/c/' }]));
  mockFetch(t, () => ({ body: rssXml([]) }));
  const fetcher = new ContentFetcher();

  const result = await fetcher.getBlogPosts('https://example.test');

  assert.equal(result.source, 'cache');
  assert.equal(result.items[0].title, 'Cacheado');
  assert.deepEqual(writes, []);
});

test('Blog: HTTP errors without a usable cache return no data', async t => {
  quietWithWriteLog(t);
  mockFetch(t, () => ({ status: 500 }));
  const fetcher = new ContentFetcher({ readCache: false });

  const result = await fetcher.getBlogPosts('https://example.test');

  assert.equal(result.source, 'none');
  assert.equal(result.items, null);
  assert.match(result.reason, /No valid RSS feed found|HTTP 500/);
});
