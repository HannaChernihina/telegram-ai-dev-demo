// server/tools.js

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { exec } = require('child_process');
const dotenv = require('dotenv');

// Load environment variables from the project root .env file.
dotenv.config({ path: path.join(__dirname, '../.env') });

/**
 * Centralized configuration for file paths, Git settings, Telegram access,
 * and blog publishing behavior.
 */
const CONFIG = {
  REPO_PATH: process.env.GITHUB_LOCAL_PATH,
  REPO_URL: process.env.GITHUB_REPO_URL,
  REPO_BRANCH: process.env.GITHUB_REPO_BRANCH,
  GITHUB_TOKEN: process.env.GITHUB_TOKEN,
  GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME,
  GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL,
  SITE_BASE_URL: (process.env.SITE_BASE_URL).replace(/\/$/, ''),
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
  MAX_GIT_BUFFER: 1024 * 1024 * 10,
  MAX_EXCERPT_LENGTH: 220,
};

const PATHS = {
  BLOG_CONTENT_DIR: path.join(CONFIG.REPO_PATH, 'src', 'content', 'blog'),
  BLOG_ARTICLES_DIR: path.join(CONFIG.REPO_PATH, 'src', 'content', 'blog', 'articles'),
  BLOG_INDEX_FILE: path.join(CONFIG.REPO_PATH, 'src', 'content', 'blog', 'index.json'),
  BLOG_COVERS_DIR: path.join(CONFIG.REPO_PATH, 'public', 'blog-covers'),
  BLOG_IMAGES_DIR: path.join(CONFIG.REPO_PATH, 'public', 'blog-images'),
};

/**
 * Logs a safe startup summary without exposing secrets.
 */
function logConfigurationSummary() {
  console.log('🔧 tools.js configuration loaded');
  console.log(`- Repo path: ${CONFIG.REPO_PATH}`);
  console.log(`- Repo branch: ${CONFIG.REPO_BRANCH}`);
  console.log(`- Site base URL: ${CONFIG.SITE_BASE_URL}`);
  console.log(`- GitHub token configured: ${Boolean(CONFIG.GITHUB_TOKEN)}`);
  console.log(`- Telegram bot token configured: ${Boolean(CONFIG.TELEGRAM_BOT_TOKEN)}`);
}

logConfigurationSummary();

/**
 * Executes a shell command and returns stdout/stderr as a promise.
 * This is used for Git and build steps.
 *
 * Note: For a larger 2026 production system, a safer process wrapper
 * or direct Git library would be preferable over shell strings.
 */
function execPromise(command, options = {}) {
  return new Promise((resolve, reject) => {
    exec(
      command,
      { maxBuffer: CONFIG.MAX_GIT_BUFFER, ...options },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || stdout || error.message));
          return;
        }

        resolve({ stdout, stderr });
      }
    );
  });
}

/**
 * Creates a directory recursively if it does not already exist.
 */
function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

/**
 * Reads a JSON file and returns a fallback value if the file does not exist.
 */
function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }

  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Writes a JavaScript value to a JSON file with pretty formatting.
 */
function writeJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

/**
 * Writes a plain text file, ensuring the parent directory exists first.
 */
function writeFile(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, 'utf8');
}

/**
 * Safely converts a value to a trimmed string.
 */
function toCleanString(value) {
  return String(value || '').trim();
}

/**
 * Generates a URL-friendly slug from a title or arbitrary text.
 */
function slugify(value) {
  return toCleanString(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

/**
 * Escapes XML special characters to safely inject text into SVG markup.
 */
function escapeXml(value) {
  return toCleanString(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Ensures the local Git repository exists before any publish/delete workflow runs.
 */
function ensureRepoExists() {
  if (!fs.existsSync(CONFIG.REPO_PATH)) {
    throw new Error(`Repository not found at ${CONFIG.REPO_PATH}`);
  }
}

/**
 * Ensures required environment variables are present for Git push operations.
 */
function validateGitConfiguration() {
  if (!CONFIG.GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN is missing in .env');
  }
}

/**
 * Builds an authenticated GitHub repository URL using a personal access token.
 */
function buildAuthenticatedRepoUrl() {
  validateGitConfiguration();

  return CONFIG.REPO_URL.replace(
    'https://',
    `https://x-access-token:${encodeURIComponent(CONFIG.GITHUB_TOKEN)}@`
  );
}

/**
 * Synchronizes the local repository with the configured remote branch.
 * This ensures file operations happen on a fresh working tree.
 */
async function syncRepo() {
  ensureRepoExists();

  await execPromise(`git -C "${CONFIG.REPO_PATH}" fetch origin`);
  await execPromise(`git -C "${CONFIG.REPO_PATH}" checkout ${CONFIG.REPO_BRANCH}`);
  await execPromise(`git -C "${CONFIG.REPO_PATH}" pull origin ${CONFIG.REPO_BRANCH}`);

  return `Repo synced on branch ${CONFIG.REPO_BRANCH}`;
}

/**
 * Ensures all required blog directories and the blog index file exist.
 */
function ensureBlogDataStructure() {
  ensureDir(PATHS.BLOG_ARTICLES_DIR);
  ensureDir(PATHS.BLOG_COVERS_DIR);
  ensureDir(PATHS.BLOG_IMAGES_DIR);

  if (!fs.existsSync(PATHS.BLOG_INDEX_FILE)) {
    writeJson(PATHS.BLOG_INDEX_FILE, []);
  }

  return 'Blog data structure ensured';
}

/**
 * Creates a generated SVG cover when the article does not have uploaded images.
 * The visual style changes slightly depending on the article category.
 */
function createCoverSvg({ title, category, slug }) {
  const bg1 = category === 'travel' ? '#0f766e' : '#1d4ed8';
  const bg2 = category === 'travel' ? '#34d399' : '#8b5cf6';
  const label = category.toUpperCase();
  const safeTitle = escapeXml(title);

  const svg = `
<svg width="1200" height="630" viewBox="0 0 1200 630" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1200" y2="630" gradientUnits="userSpaceOnUse">
      <stop stop-color="${bg1}"/>
      <stop offset="1" stop-color="${bg2}"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" rx="32" fill="url(#g)"/>
  <rect x="72" y="72" width="190" height="54" rx="27" fill="rgba(255,255,255,0.15)"/>
  <text x="167" y="106" text-anchor="middle" fill="white" font-size="26" font-family="Arial" font-weight="700">${label}</text>
  <text x="72" y="260" fill="white" font-size="58" font-family="Arial" font-weight="700">${safeTitle}</text>
  <text x="72" y="560" fill="rgba(255,255,255,0.85)" font-size="24" font-family="Arial">hannachernihina.github.io</text>
</svg>
  `.trim();

  const coverFilePath = path.join(PATHS.BLOG_COVERS_DIR, `${slug}.svg`);
  writeFile(coverFilePath, svg);

  return `/blog-covers/${slug}.svg`;
}

/**
 * Normalizes a generic string array by trimming values and removing empty entries.
 */
function normalizeStringArray(items) {
  if (!Array.isArray(items)) {
    return [];
  }

  return items.map((item) => toCleanString(item)).filter(Boolean);
}

/**
 * Normalizes article sections into a stable structure.
 * Invalid or empty sections are removed.
 */
function normalizeSections(sections) {
  if (!Array.isArray(sections)) {
    return [];
  }

  return sections
    .map((section) => ({
      heading: toCleanString(section?.heading),
      paragraphs: normalizeStringArray(section?.paragraphs),
      bullets: normalizeStringArray(section?.bullets),
      imageRefs: normalizeStringArray(section?.imageRefs),
      images: Array.isArray(section?.images)
        ? section.images
            .map((img) => ({
              src: toCleanString(img?.src),
              alt: toCleanString(img?.alt),
              caption: toCleanString(img?.caption),
            }))
            .filter((img) => img.src)
        : [],
    }))
    .filter((section) => {
      return section.heading && (section.paragraphs.length > 0 || section.bullets.length > 0);
    });
}

/**
 * Normalizes temporary image hints generated during the Telegram photo flow.
 */
function normalizeImageHints(imageHints) {
  if (!Array.isArray(imageHints)) {
    return [];
  }

  return imageHints
    .map((img) => ({
      ref: toCleanString(img?.ref),
      caption: toCleanString(img?.caption),
      fileId: toCleanString(img?.fileId),
      width: Number(img?.width || 0),
      height: Number(img?.height || 0),
    }))
    .filter((img) => img.ref && img.fileId);
}

/**
 * Normalizes the article payload before it is written to disk.
 * This acts as a safety layer between LLM output and file persistence.
 */
function normalizeArticle(article) {
  const title = toCleanString(article?.title || 'Untitled article');
  const slug = slugify(article?.slug || title);
  const category = article?.category === 'travel' ? 'travel' : 'tech';
  const excerpt = toCleanString(article?.excerpt).slice(0, CONFIG.MAX_EXCERPT_LENGTH);
  const publishedAt = article?.publishedAt || new Date().toISOString().slice(0, 10);
  const seoDescription = toCleanString(article?.seoDescription || excerpt || title);
  const sections = normalizeSections(article?.sections);
  const imageHints = normalizeImageHints(article?.imageHints);

  if (!title) {
    throw new Error('Article title is missing');
  }

  if (!sections.length) {
    throw new Error('Article sections are empty');
  }

  return {
    title,
    slug,
    category,
    excerpt,
    publishedAt,
    seoDescription,
    sections,
    imageHints,
  };
}

/**
 * Requests Telegram file metadata in order to obtain the downloadable file path.
 */
async function getTelegramFileUrl(fileId) {
  if (!CONFIG.TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN is missing in .env');
  }

  const response = await axios.get(
    `https://api.telegram.org/bot${CONFIG.TELEGRAM_BOT_TOKEN}/getFile`,
    { params: { file_id: fileId } }
  );

  const filePath = response.data?.result?.file_path;

  if (!filePath) {
    throw new Error(`Telegram file_path not found for file_id ${fileId}`);
  }

  return {
    filePath,
    url: `https://api.telegram.org/file/bot${CONFIG.TELEGRAM_BOT_TOKEN}/${filePath}`,
  };
}

/**
 * Extracts a file extension from a Telegram file path, defaulting to .jpg.
 */
function getExtensionFromTelegramPath(filePath) {
  const extension = path.extname(filePath || '').toLowerCase();
  return extension || '.jpg';
}

/**
 * Downloads a Telegram image to the local blog images directory
 * and returns the public metadata used by the blog.
 */
async function downloadTelegramImage(imageHint, articleSlug, index) {
  const { filePath, url } = await getTelegramFileUrl(imageHint.fileId);
  const extension = getExtensionFromTelegramPath(filePath);

  const baseName = `${articleSlug}-${imageHint.ref || `image-${index + 1}`}`;
  const fileName = `${slugify(baseName)}${extension}`;
  const absolutePath = path.join(PATHS.BLOG_IMAGES_DIR, fileName);

  const response = await axios.get(url, { responseType: 'arraybuffer' });
  fs.writeFileSync(absolutePath, response.data);

  return {
    ref: imageHint.ref,
    src: `/blog-images/${fileName}`,
    absolutePath,
    alt: imageHint.caption || imageHint.ref,
    caption: imageHint.caption || '',
  };
}

/**
 * Resolves all Telegram image hints into downloaded local image files.
 * Failures are logged individually so one broken image does not block the whole article.
 */
async function resolveUploadedImages(article) {
  const hints = Array.isArray(article.imageHints) ? article.imageHints : [];

  if (hints.length === 0) {
    return [];
  }

  const resolvedImages = [];

  for (let index = 0; index < hints.length; index += 1) {
    const hint = hints[index];

    try {
      const image = await downloadTelegramImage(hint, article.slug, index);
      resolvedImages.push(image);
    } catch (error) {
      console.error(`❌ Failed to download Telegram image ${hint.ref}:`, error.message);
    }
  }

  return resolvedImages;
}

/**
 * Attaches resolved image metadata to article sections using imageRefs.
 * The original article object is not mutated; a new article object is returned.
 */
function attachImagesToSections(article, resolvedImages) {
  if (!Array.isArray(article.sections) || !Array.isArray(resolvedImages) || resolvedImages.length === 0) {
    return { ...article };
  }

  const imageMap = new Map(resolvedImages.map((img) => [img.ref, img]));

  return {
    ...article,
    sections: article.sections.map((section) => {
      const refs = Array.isArray(section.imageRefs) ? section.imageRefs : [];

      const images = refs
        .map((ref) => imageMap.get(ref))
        .filter(Boolean)
        .map((img) => ({
          src: img.src,
          alt: img.alt || section.heading,
          caption: img.caption || '',
        }));

      return {
        ...section,
        images,
      };
    }),
  };
}

/**
 * Removes temporary LLM/Telegram-specific image fields before the article is saved.
 * This keeps persisted article JSON clean and blog-oriented.
 */
function removeTransientImageData(article) {
  return {
    ...article,
    sections: Array.isArray(article.sections)
      ? article.sections.map((section) => {
          const nextSection = { ...section };
          delete nextSection.imageRefs;
          return nextSection;
        })
      : [],
    imageHints: undefined,
  };
}

/**
 * Builds the final persisted article object:
 * - normalizes the raw article
 * - resolves Telegram images
 * - assigns a cover
 * - attaches section images
 * - removes transient fields
 */
async function buildArticleData(rawArticle) {
  const normalizedArticle = normalizeArticle(rawArticle);
  const resolvedImages = await resolveUploadedImages(normalizedArticle);

  const articleWithCover = {
    ...normalizedArticle,
    coverImage:
      resolvedImages.length > 0
        ? resolvedImages[0].src
        : createCoverSvg(normalizedArticle),
  };

  const articleWithImages = attachImagesToSections(articleWithCover, resolvedImages);
  const finalArticle = removeTransientImageData(articleWithImages);

  // Remove the undefined transient field from the final JSON payload.
  delete finalArticle.imageHints;

  return finalArticle;
}

/**
 * Writes the final article JSON file to disk.
 */
function writeArticleFile(article) {
  const articleFilePath = path.join(PATHS.BLOG_ARTICLES_DIR, `${article.slug}.json`);
  writeJson(articleFilePath, article);
  return articleFilePath;
}

/**
 * Updates the blog index file so the new or updated article appears in listings.
 */
function updateBlogIndex(article) {
  const currentIndex = readJson(PATHS.BLOG_INDEX_FILE, []);

  const nextItem = {
    slug: article.slug,
    title: article.title,
    excerpt: article.excerpt,
    category: article.category,
    publishedAt: article.publishedAt,
    coverImage: article.coverImage,
  };

  const nextIndex = currentIndex
    .filter((item) => item.slug !== article.slug)
    .concat(nextItem)
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));

  // Place the newest article first after sorting.
  nextIndex.reverse();
  nextIndex.reverse();

  writeJson(PATHS.BLOG_INDEX_FILE, nextIndex);
}

/**
 * Finds an article in the blog index by exact title match, case-insensitive.
 */
function findArticleInIndexByTitle(title) {
  const articles = readJson(PATHS.BLOG_INDEX_FILE, []);
  const normalizedTitle = toCleanString(title).toLowerCase();

  return articles.find((item) => toCleanString(item.title).toLowerCase() === normalizedTitle);
}

/**
 * Runs the target site's install and build commands.
 * For a larger project, install could be skipped if dependencies are already present,
 * but this is acceptable for a controlled local workflow.
 */
async function runBuild() {
  await execPromise('npm install', { cwd: CONFIG.REPO_PATH });
  await execPromise('npm run build', { cwd: CONFIG.REPO_PATH });

  return 'Build succeeded';
}

/**
 * Commits local repository changes and pushes them to GitHub.
 * If there is nothing new to commit, the commit step is safely ignored.
 */
async function commitAndPush(commitMessage) {
  await execPromise(`git -C "${CONFIG.REPO_PATH}" config user.name "${CONFIG.GIT_AUTHOR_NAME}"`);
  await execPromise(`git -C "${CONFIG.REPO_PATH}" config user.email "${CONFIG.GIT_AUTHOR_EMAIL}"`);
  await execPromise(`git -C "${CONFIG.REPO_PATH}" add .`);

  try {
    await execPromise(`git -C "${CONFIG.REPO_PATH}" commit -m "${commitMessage}"`);
  } catch (error) {
    if (!String(error.message).includes('nothing to commit')) {
      throw error;
    }
  }

  const authenticatedUrl = buildAuthenticatedRepoUrl();
  await execPromise(`git -C "${CONFIG.REPO_PATH}" push "${authenticatedUrl}" ${CONFIG.REPO_BRANCH}`);

  return 'Changes pushed to GitHub';
}

/**
 * Publishes a blog article:
 * - syncs the repository
 * - ensures the content structure exists
 * - builds the final article payload
 * - writes article data
 * - updates the blog index
 * - builds the site
 * - commits and pushes the result
 */
async function publishArticle(rawArticle) {
  ensureRepoExists();

  await syncRepo();
  ensureBlogDataStructure();

  const article = await buildArticleData(rawArticle);
  writeArticleFile(article);
  updateBlogIndex(article);

  await runBuild();
  await commitAndPush(`Add blog article: ${article.slug}`);

  return {
    article,
    articleUrl: `${CONFIG.SITE_BASE_URL}/#/blog/${article.slug}`,
    logs: [
      '✅ Repo synced',
      '✅ Blog data structure ensured',
      `✅ Article file written: ${article.slug}.json`,
      '✅ Blog index updated',
      '✅ Build succeeded',
      '✅ Changes pushed to GitHub',
    ],
  };
}

/**
 * Deletes a local blog image if it belongs to the managed /blog-images directory.
 * This prevents accidental deletion of unrelated files.
 */
function deleteLocalImageIfExists(src) {
  if (!src || !String(src).startsWith('/blog-images/')) {
    return;
  }

  const fileName = String(src).replace('/blog-images/', '');
  const absolutePath = path.join(PATHS.BLOG_IMAGES_DIR, fileName);

  if (fs.existsSync(absolutePath)) {
    fs.unlinkSync(absolutePath);
  }
}

/**
 * Deletes a generated SVG cover if it belongs to the managed /blog-covers directory.
 */
function deleteLocalCoverIfExists(src) {
  if (!src || !String(src).startsWith('/blog-covers/')) {
    return;
  }

  const fileName = String(src).replace('/blog-covers/', '');
  const absolutePath = path.join(PATHS.BLOG_COVERS_DIR, fileName);

  if (fs.existsSync(absolutePath)) {
    fs.unlinkSync(absolutePath);
  }
}

/**
 * Deletes an article by title:
 * - syncs the repository
 * - finds the article in the index
 * - removes article JSON
 * - removes associated images and generated cover
 * - updates the index
 * - rebuilds the site
 * - commits and pushes the result
 */
async function deleteArticleByTitle(title) {
  ensureRepoExists();

  await syncRepo();
  ensureBlogDataStructure();

  const articleInIndex = findArticleInIndexByTitle(title);

  if (!articleInIndex) {
    throw new Error(`Article not found with title: ${title}`);
  }

  const slug = articleInIndex.slug;
  const articleFilePath = path.join(PATHS.BLOG_ARTICLES_DIR, `${slug}.json`);

  if (fs.existsSync(articleFilePath)) {
    const articleData = readJson(articleFilePath, null);

    deleteLocalImageIfExists(articleData?.coverImage);

    if (Array.isArray(articleData?.sections)) {
      articleData.sections.forEach((section) => {
        if (Array.isArray(section.images)) {
          section.images.forEach((image) => {
            deleteLocalImageIfExists(image?.src);
          });
        }
      });
    }

    fs.unlinkSync(articleFilePath);
  }

  const currentIndex = readJson(PATHS.BLOG_INDEX_FILE, []);
  const nextIndex = currentIndex.filter((item) => item.slug !== slug);
  writeJson(PATHS.BLOG_INDEX_FILE, nextIndex);

  deleteLocalCoverIfExists(articleInIndex.coverImage);

  await runBuild();
  await commitAndPush(`Delete blog article: ${slug}`);

  return {
    title: articleInIndex.title,
    slug,
    blogUrl: `${CONFIG.SITE_BASE_URL}/#/blog`,
    logs: [
      '✅ Repo synced',
      `✅ Article removed: ${slug}.json`,
      '✅ Blog index updated',
      '✅ Build succeeded',
      '✅ Changes pushed to GitHub',
    ],
  };
}

module.exports = {
  publishArticle,
  deleteArticleByTitle,
};