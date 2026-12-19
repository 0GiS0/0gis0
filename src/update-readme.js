const fs = require('fs');
const path = require('path');
const ContentFetcher = require('./content-fetcher');

const README_PATH = path.join(__dirname, '..', 'README.md');
const PREVIEW_PATH = path.join(__dirname, '..', 'README-preview.md');

const SECTIONS = [
  { name: 'youtube', fetch: 'getYouTubeVideos', render: 'generateVideoSection' },
  { name: 'blog', fetch: 'getBlogPosts', render: 'generateBlogSection' }
];

function findSections(readme) {
  const markers = [...readme.matchAll(/^<!-- (youtube|blog)-section:(start|end) -->\r?$/gm)];
  const expected = ['youtube:start', 'youtube:end', 'blog:start', 'blog:end'];
  if (markers.length !== expected.length ||
    markers.some(([, name, boundary], index) => `${name}:${boundary}` !== expected[index])) {
    throw new Error('Invalid or missing content section markers in README.md');
  }

  return SECTIONS.map((section, index) => {
    const [start, end] = markers.slice(index * 2, index * 2 + 2);
    return { ...section, start: start.index + start[0].length + 1, end: end.index };
  });
}

async function generateReadme({ readCache = true, writeCache = false } = {}) {
  const current = fs.readFileSync(README_PATH, 'utf8');
  const sections = findSections(current);
  const fetcher = new ContentFetcher({ readCache, writeCache });
  const results = await Promise.all(sections.map(section => fetcher[section.fetch]()));
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  let readme = current;

  for (let index = sections.length - 1; index >= 0; index--) {
    const { name, render, start, end } = sections[index];
    const { items, source, reason } = results[index];
    if (!items) {
      console.warn(`[${name}] source: published (no live or cached data: ${reason})`);
      continue;
    }

    const content = fetcher[render](items).replaceAll('\n', eol);
    readme = readme.slice(0, start) + content + readme.slice(end);
    if (source === 'cache') {
      console.warn(`[${name}] source: cache (${items.length} items; live feed failed: ${reason})`);
    } else {
      console.log(`[${name}] source: live (${items.length} items)`);
    }
  }
  return readme;
}

async function updateReadme() {
  const readme = await generateReadme({ writeCache: true });
  if (readme !== fs.readFileSync(README_PATH, 'utf8')) {
    const temporary = `${README_PATH}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, readme, 'utf8');
      fs.renameSync(temporary, README_PATH);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    console.log('README.md updated');
  } else {
    console.log('README.md unchanged');
  }
}

async function previewReadme() {
  fs.writeFileSync(PREVIEW_PATH, await generateReadme(), 'utf8');
  console.log('Preview written to README-preview.md');
}

if (require.main === module) {
  const run = process.argv.includes('--preview') ? previewReadme : updateReadme;
  run().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { generateReadme, previewReadme };
