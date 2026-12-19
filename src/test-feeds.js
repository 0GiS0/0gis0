const ContentFetcher = require('./content-fetcher');

async function testFeeds() {
  const fetcher = new ContentFetcher({ readCache: false, writeCache: false });
  const checks = [
    ['YouTube', () => fetcher.getYouTubeVideos()],
    ['Blog', () => fetcher.getBlogPosts()]
  ];

  for (const [label, fetch] of checks) {
    const { items, source, reason } = await fetch();
    if (source !== 'live') {
      console.error(`${label}: no usable live data (${reason})`);
      process.exitCode = 1;
    } else {
      console.log(`${label}: ${items.length} live items`);
      for (const item of items) {
        console.log(`- ${item.title}: ${item.link}`);
      }
    }
  }
}

if (require.main === module) {
  testFeeds().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
