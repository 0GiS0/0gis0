const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ContentFetcher = require('../src/content-fetcher');
const { generateReadme, previewReadme } = require('../src/update-readme');

const README_PATH = path.resolve(__dirname, '../README.md');
const published = [
  'Custom heading',
  '<!-- youtube-section:start -->',
  'Published videos',
  '<!-- youtube-section:end -->',
  'Custom text between sections',
  '<!-- blog-section:start -->',
  'Published posts',
  '<!-- blog-section:end -->',
  'Custom footer',
  ''
].join('\r\n');

const POST = { title: 'New article', link: 'https://example.test/article', publishDate: '2 de enero de 2026' };
const BLOG = { items: [POST], source: 'live', reason: null };
const NO_VIDEOS = { items: null, source: 'none', reason: 'offline' };

function mockReadme(t, readme) {
  const originalRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) =>
    file === README_PATH ? readme : originalRead(file, ...rest));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
}

test('one failed source preserves its block and unrelated README content byte for byte', async t => {
  mockReadme(t, published);
  t.mock.method(ContentFetcher.prototype, 'getYouTubeVideos', async () => NO_VIDEOS);
  t.mock.method(ContentFetcher.prototype, 'getBlogPosts', async () => BLOG);

  const readme = await generateReadme();
  const renderedBlog = new ContentFetcher().generateBlogSection([POST]).replaceAll('\n', '\r\n');
  assert.equal(readme, published.replace('Published posts\r\n', renderedBlog));
});

test('missing, repeated, reversed or overlapping markers fail before any fetch or write', async t => {
  let current = published;
  const originalRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) =>
    file === README_PATH ? current : originalRead(file, ...rest));
  t.mock.method(ContentFetcher.prototype, 'getYouTubeVideos', () => assert.fail('unexpected fetch'));
  t.mock.method(ContentFetcher.prototype, 'getBlogPosts', () => assert.fail('unexpected fetch'));
  t.mock.method(fs, 'writeFileSync', () => assert.fail('unexpected write'));

  for (const malformed of [
    published.replace('<!-- blog-section:start -->', ''),
    published.replace('Published posts', '<!-- blog-section:start -->'),
    published.replace('youtube-section:start', 'youtube-section:end'),
    published.replace('<!-- youtube-section:end -->\r\n', '')
      .replace('Published posts', 'Published posts\r\n<!-- youtube-section:end -->')
  ]) {
    current = malformed;
    await assert.rejects(previewReadme(), /Invalid or missing content section markers/);
  }
});

test('preview writes only its own file and propagates write failures', async t => {
  mockReadme(t, published);
  t.mock.method(ContentFetcher.prototype, 'getYouTubeVideos', async function () {
    assert.equal(this.writeCache, false);
    return NO_VIDEOS;
  });
  t.mock.method(ContentFetcher.prototype, 'getBlogPosts', async function () {
    assert.equal(this.writeCache, false);
    return BLOG;
  });
  const write = t.mock.method(fs, 'writeFileSync', (file, content) => {
    assert.equal(file, path.resolve(__dirname, '../README-preview.md'));
    assert.match(content, /New article/);
    throw new Error('disk full');
  });

  await assert.rejects(previewReadme(), /disk full/);
  assert.equal(write.mock.callCount(), 1);
});
