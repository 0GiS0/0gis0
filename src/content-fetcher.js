const Parser = require('rss-parser');
const fs = require('fs');
const path = require('path');

// Caches of the last successfully fetched content (blog posts with their real
// thumbnails, and YouTube videos). They are only written after a live fetch
// returns usable items, so a failed or empty fetch never overwrites them.
const BLOG_POSTS_CACHE_FILE = path.join(__dirname, 'last-known-posts.json');
const VIDEOS_CACHE_FILE = path.join(__dirname, 'last-known-videos.json');

// An item is usable only when it has the fields the README needs.
function isUsableItem(item) {
  return Boolean(item) &&
    typeof item.title === 'string' && item.title.trim() !== '' &&
    typeof item.link === 'string' &&
    URL.canParse(item.link) && ['https:', 'http:'].includes(new URL(item.link).protocol);
}

function usableItems(feed) {
  return feed && Array.isArray(feed.items)
    ? feed.items.filter(item => isUsableItem(item) &&
      typeof item.pubDate === 'string' && Number.isFinite(Date.parse(item.pubDate)))
    : [];
}

// Checks whether a URL points to a WordPress emoji image (typically hosted
// on s.w.org's CDN) so that such images can be excluded when looking for a
// real featured/thumbnail image. The host is validated using proper URL
// parsing (instead of a raw substring match) to avoid being bypassed by
// URLs that merely contain "s.w.org" somewhere in the path or query string.
function isEmojiImageUrl(url) {
  if (!url) {
    return false;
  }

  if (url.includes('emoji')) {
    return true;
  }

  try {
    const { hostname } = new URL(url);
    return hostname === 's.w.org' || hostname.endsWith('.s.w.org');
  } catch (error) {
    // If the URL can't be parsed, fall back to treating it as non-emoji.
    return false;
  }
}

class ContentFetcher {
  constructor({ readCache = true, writeCache = true } = {}) {
    this.readCache = readCache;
    this.writeCache = writeCache;
    this.parser = new Parser({
      customFields: {
        item: [
          'media:content',
          'media:thumbnail',
          'content:encoded',
          'wp:featured_media',
          'media:group',
          'enclosure',
          'yt:videoId'
        ]
      }
    });
  }

  // Some WordPress feeds occasionally include stray, unescaped "&"
  // characters outside of CDATA sections (e.g. injected by ads/tracking
  // plugins), which makes the feed invalid XML and breaks parsing with
  // errors like "Invalid character in entity name". To make parsing more
  // resilient, escape bare "&" characters that are not part of a valid
  // XML entity, while leaving CDATA sections untouched (their content is
  // treated as literal text by the XML parser, so it doesn't need - and
  // must not get - entity escaping).
  sanitizeXml(xml) {
    const parts = xml.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/g);
    return parts
      .map(part => {
        if (part.startsWith('<![CDATA[')) {
          return part;
        }
        return part.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');
      })
      .join('');
  }

  async fetchAndParseFeed(rssUrl) {
    const response = await fetch(rssUrl);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching ${rssUrl}`);
    }
    const rawXml = await response.text();
    try {
      return await this.parser.parseString(rawXml);
    } catch (error) {
      // Retry once with sanitized XML in case the failure was caused by
      // stray unescaped ampersands in the feed.
      console.log(`Initial parse failed for ${rssUrl} (${error.message}), retrying with sanitized XML...`);
      return await this.parser.parseString(this.sanitizeXml(rawXml));
    }
  }

  // Returns cached items only when the file holds a non-empty array of usable
  // items. Malformed or empty caches are ignored, never treated as valid data.
  readCacheFile(file, label) {
    if (!this.readCache || !fs.existsSync(file)) {
      return null;
    }
    try {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(cached) && cached.length > 0 && cached.every(isUsableItem)) {
        return cached;
      }
      console.log(`Ignoring malformed or empty cache of ${label}`);
    } catch (error) {
      console.log(`Could not read cache of ${label}: ${error.message}`);
    }
    return null;
  }

  // Writes through a temporary file so an interrupted write cannot leave a
  // truncated cache. Failures propagate: a cache we cannot update is an error.
  writeCacheFile(file, items, label) {
    if (!this.writeCache) {
      return;
    }
    const tmpFile = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpFile, JSON.stringify(items, null, 2), 'utf8');
      fs.renameSync(tmpFile, file);
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
    console.log(`Saved cache of ${label}`);
  }

  // Describes a result that did not come from a live feed.
  degradedResult(file, label, reason) {
    const cached = this.readCacheFile(file, label);
    return cached
      ? { items: cached, source: 'cache', reason }
      : { items: null, source: 'none', reason };
  }

  extractVideoId(url) {
    // Extract video ID from YouTube URL (supports regular videos and shorts)
    // This is used as a fallback when yt:videoId field is not available in RSS feed
    const match = url.match(/(?:youtube\.com\/watch\?v=|youtube\.com\/shorts\/|youtu\.be\/)([^&\n?#]+)/);
    return match ? match[1] : null;
  }

  isShort(url) {
    // Check if the URL is a YouTube Short
    return url.includes('/shorts/');
  }

  async extractWordPressImage(item) {
    // Try multiple methods to extract WordPress featured image
    // Priority: RSS feeds fields first, then Open Graph (featured image), then content fallback
    let thumbnail = null;
    
    // Method 1: WordPress media namespace (most reliable for WordPress)
    if (item['media:content']) {
      if (Array.isArray(item['media:content'])) {
        // If it's an array, get the first image
        const imageContent = item['media:content'].find(media => 
          media.$ && media.$.type && media.$.type.startsWith('image/')
        );
        if (imageContent && imageContent.$.url) {
          thumbnail = imageContent.$.url;
          console.log(`Found media:content thumbnail: ${thumbnail}`);
        }
      } else if (item['media:content'].$ && item['media:content'].$.url) {
        thumbnail = item['media:content'].$.url;
        console.log(`Found media:content thumbnail: ${thumbnail}`);
      }
    }
    
    // Method 2: WordPress thumbnail namespace
    if (!thumbnail && item['media:thumbnail'] && item['media:thumbnail'].$ && item['media:thumbnail'].$.url) {
      thumbnail = item['media:thumbnail'].$.url;
      console.log(`Found media:thumbnail: ${thumbnail}`);
    }
    
    // Method 3: Check for WordPress featured image in custom fields
    if (!thumbnail && item['wp:featured_media']) {
      thumbnail = item['wp:featured_media'];
      console.log(`Found wp:featured_media: ${thumbnail}`);
    }
    
    // Method 4: Try to fetch Open Graph image from the article URL (featured image - high priority)
    if (!thumbnail && item.link) {
      try {
        const response = await fetch(item.link);
        const html = await response.text();
        
        // First priority: Open Graph image (this is the featured image in WordPress)
        const ogImageMatch = html.match(/<meta[^>]+property="og:image"[^>]+content="([^">]+)"/i);
        if (ogImageMatch) {
          thumbnail = ogImageMatch[1];
          console.log(`Found Open Graph image (featured image): ${thumbnail}`);
        }
        
        // Second priority: Try to find featured-image div in the actual page
        if (!thumbnail) {
          const featuredImageMatch = html.match(/<div[^>]+class="[^"]*featured-image[^"]*"[^>]*>(.*?)<\/div>/is);
          if (featuredImageMatch) {
            const featuredImageContent = featuredImageMatch[1];
            const imgMatch = featuredImageContent.match(/<img[^>]+src="([^">]+)"/);
            if (imgMatch && !isEmojiImageUrl(imgMatch[1])) {
              thumbnail = imgMatch[1];
              console.log(`Found featured-image div in page: ${thumbnail}`);
            }
          }
        }
      } catch (error) {
        // Silently fail if we can't fetch the page
        console.log(`Could not fetch page content for ${item.link}: ${error.message}`);
      }
    }
    
    // Method 5: Extract from content:encoded as fallback (WordPress full content)
    if (!thumbnail && item['content:encoded']) {
      // First, try to find image in featured-image div
      const featuredImageMatch = item['content:encoded'].match(/<div[^>]+class="[^"]*featured-image[^"]*"[^>]*>(.*?)<\/div>/is);
      if (featuredImageMatch) {
        const featuredImageContent = featuredImageMatch[1];
        const imgMatch = featuredImageContent.match(/<img[^>]+src="([^">]+)"/);
        if (imgMatch && !isEmojiImageUrl(imgMatch[1])) {
          thumbnail = imgMatch[1];
          console.log(`Found featured-image div in content:encoded: ${thumbnail}`);
        }
      }
      
      // If not found in featured-image div, look for the first non-emoji image in the full content
      if (!thumbnail) {
        const imgMatches = item['content:encoded'].match(/<img[^>]+src="([^">]+)"/g);
        if (imgMatches) {
          for (const match of imgMatches) {
            const srcMatch = match.match(/src="([^">]+)"/);
            if (srcMatch && !isEmojiImageUrl(srcMatch[1])) {
              thumbnail = srcMatch[1];
              console.log(`Found fallback image in content: ${thumbnail}`);
              break;
            }
          }
        }
      }
    }
    
    return thumbnail;
  }

  async getYouTubeVideos(channelId = '@returngis', limit = 3) {
    let videos;
    try {
      const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=UC140iBrEZbOtvxWsJ-Tb0lQ`;
      console.log('Fetching YouTube videos...');
      
      const feed = await this.parser.parseURL(rssUrl);
      const items = usableItems(feed).slice(0, limit);
      if (items.length === 0) {
        throw new Error(`no usable items in ${rssUrl}`);
      }
      videos = items.map(item => {
        // Extract video ID: prioritize yt:videoId field from RSS feed, fallback to URL extraction
        const videoId = item['yt:videoId'] || this.extractVideoId(item.link);
        // Use mqdefault as it works for both regular videos and shorts
        const thumbnail = videoId ? `https://img.youtube.com/vi/${videoId}/mqdefault.jpg` : null;
        
        // Check if it's a short based on the title (shorts often have #shorts)
        const isShort = item.title && item.title.toLowerCase().includes('#shorts');
        // Build the appropriate link (convert to shorts URL if it's a short)
        const link = isShort && videoId ? `https://www.youtube.com/shorts/${videoId}` : item.link;
        
        return {
          title: item.title,
          link: link,
          publishDate: new Date(item.pubDate).toLocaleDateString('es-ES', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
          }),
          description: item.contentSnippet || item.content || '',
          thumbnail: thumbnail,
          isShort: isShort
        };
      });
      
      console.log(`Found ${videos.length} YouTube videos`);
    } catch (error) {
      console.error('Error fetching YouTube videos:', error.message);
      return this.degradedResult(VIDEOS_CACHE_FILE, 'YouTube videos', error.message);
    }
    this.writeCacheFile(VIDEOS_CACHE_FILE, videos, 'YouTube videos');
    return { items: videos, source: 'live', reason: null };
  }

  async getBlogPosts(blogUrl = 'https://www.returngis.net', limit = 3) {
    let livePosts = null;
    let lastError = 'No valid RSS feed found';
    try {
      // Try common RSS feed URLs
      const rssUrls = [
        `${blogUrl}/feed/`,
        `${blogUrl}/rss/`,
        `${blogUrl}/feed.xml`,
        `${blogUrl}/rss.xml`
      ];
      
      console.log('Fetching blog posts...');
      
      for (const rssUrl of rssUrls) {
        try {
          const feed = await this.fetchAndParseFeed(rssUrl);
          const items = usableItems(feed).slice(0, limit);
          if (items.length === 0) {
            throw new Error(`no usable items in ${rssUrl}`);
          }
          const posts = await Promise.all(items.map(async (item) => {
            // Use the specialized WordPress image extraction method
            let thumbnail = await this.extractWordPressImage(item);
            
            // Log what we found for debugging
            if (thumbnail) {
              console.log(`Found thumbnail for "${item.title}": ${thumbnail}`);
            } else {
              console.log(`No thumbnail found for "${item.title}", trying fallback methods...`);
            }
            
            // Additional fallback methods if the specialized method didn't work
            if (!thumbnail) {
              // Check for enclosure (common in RSS feeds for images)
              if (item.enclosure && item.enclosure.url) {
                thumbnail = item.enclosure.url;
              }
              
              // Check for featured-image div in regular content
              if (!thumbnail && item.content) {
                const featuredImageMatch = item.content.match(/<div[^>]+class="[^"]*featured-image[^"]*"[^>]*>(.*?)<\/div>/is);
                if (featuredImageMatch) {
                  const featuredImageContent = featuredImageMatch[1];
                  const imgMatch = featuredImageContent.match(/<img[^>]+src="([^">]+)"/);
                  if (imgMatch && !isEmojiImageUrl(imgMatch[1])) {
                    thumbnail = imgMatch[1];
                    console.log(`Found featured-image in fallback content: ${thumbnail}`);
                  }
                }
              }
              
              // Check for non-emoji image in regular content (if not found in featured-image)
              if (!thumbnail && item.content) {
                const imgMatches = item.content.match(/<img[^>]+src="([^">]+)"/g);
                if (imgMatches) {
                  for (const match of imgMatches) {
                    const srcMatch = match.match(/src="([^">]+)"/);
                    if (srcMatch && !isEmojiImageUrl(srcMatch[1])) {
                      thumbnail = srcMatch[1];
                      break;
                    }
                  }
                }
              }
              
              // Try to extract from description/summary
              if (!thumbnail && item.summary) {
                const imgMatch = item.summary.match(/<img[^>]+src="([^">]+)"/);
                if (imgMatch) {
                  thumbnail = imgMatch[1];
                }
              }
            }
            
            // Fallback to a generic blog image (placehold.co is a maintained
            // service; the previously used via.placeholder.com is defunct
            // and produces broken images)
            if (!thumbnail) {
              thumbnail = "https://placehold.co/600x400/339933/ffffff?text=Blog+Post";
            }
            
            return {
              title: item.title,
              link: item.link,
              publishDate: new Date(item.pubDate).toLocaleDateString('es-ES', {
                year: 'numeric',
                month: 'long',
                day: 'numeric'
              }),
              description: item.contentSnippet || item.content || '',
              thumbnail: thumbnail
            };
          }));
          
          console.log(`Found ${posts.length} blog posts from ${rssUrl}`);
          livePosts = posts;
          break;
        } catch (e) {
          lastError = e.message;
          console.log(`Failed to fetch from ${rssUrl}: ${e.message}`);
        }
      }

      if (!livePosts) {
        throw new Error(lastError);
      }
    } catch (error) {
      console.error('Error fetching blog posts:', error.message);
      return this.degradedResult(BLOG_POSTS_CACHE_FILE, 'blog posts', error.message);
    }
    this.writeCacheFile(BLOG_POSTS_CACHE_FILE, livePosts, 'blog posts');
    return { items: livePosts, source: 'live', reason: null };
  }

  generateVideoSection(videos) {
    if (!videos || videos.length === 0) {
      return '<!-- No hay vídeos disponibles -->';
    }

    let section = '\n## 🎥 Mis últimos vídeos en YouTube\n\n';
    section += '<div align="center">\n\n';
    section += '<table>\n<tr>\n';

    videos.forEach(video => {
      section += `<td align="center" width="33%">\n`;
      if (video.thumbnail) {
        section += `<a href="${video.link}">\n`;
        section += `<img src="${video.thumbnail}" alt="${video.title}" width="280"/>\n`;
        section += `</a>\n`;
      }
      section += `<br/>\n`;
      section += `<a href="${video.link}"><strong>${video.title}</strong></a>\n`;
      if (video.publishDate) {
        section += `<br/>\n`;
        section += `<sub>📅 ${video.publishDate}</sub>\n`;
      }
      section += `</td>\n`;
    });
    
    section += '</tr>\n</table>\n\n';
    section += '[![YouTube Channel](https://img.shields.io/badge/Ver%20todos%20los%20vídeos-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/@returngis)\n\n';
    section += '</div>\n\n';
    
    return section;
  }

  generateBlogSection(posts) {
    if (!posts || posts.length === 0) {
      return '<!-- No hay artículos disponibles -->';
    }

    let section = '\n## 📝 Mis últimos artículos en el blog\n\n';
    section += '<div align="center">\n\n';
    section += '<table>\n<tr>\n';
    
    posts.forEach(post => {
      section += `<td align="center" width="33%">\n`;
      if (post.thumbnail) {
        section += `<a href="${post.link}">\n`;
        section += `<img src="${post.thumbnail}" alt="${post.title}" width="280" height="158"/>\n`;
        section += `</a>\n`;
      }
      section += `<br/>\n`;
      section += `<a href="${post.link}"><strong>${post.title}</strong></a>\n`;
      section += `<br/>\n`;
      section += `<sub>📅 ${post.publishDate}</sub>\n`;
      section += `</td>\n`;
    });
    
    section += '</tr>\n</table>\n\n';
    section += '[![Blog](https://img.shields.io/badge/Ver%20todos%20los%20artículos-339933?style=for-the-badge&logo=github-pages&logoColor=white)](https://www.returngis.net)\n\n';
    section += '</div>\n\n';
    
    return section;
  }
}

module.exports = ContentFetcher;