// server/llm.js

const path = require('path');
const dotenv = require('dotenv');
const OpenAI = require('openai');

// Load environment variables from the project root.
// This allows the server folder to reuse the shared .env file one level above.
dotenv.config({ path: path.join(__dirname, '../.env') });

/**
 * Centralized configuration values used by the LLM layer.
 * Keeping them in one place makes the file easier to maintain and safer to update.
 */
const CONFIG = {
  MODEL: 'gpt-4o-mini',
  TEMPERATURE: 0.7,
  DEFAULT_CONFIRMATION_MESSAGE: 'Créer cet article ?',
  DEFAULT_ANALYSIS_MESSAGE: 'Draft generated',
  MAX_EXCERPT_LENGTH: 220,
  MAX_PARAGRAPHS_PER_SECTION: 4,
  MAX_BULLETS_PER_SECTION: 8,
  MAX_IMAGE_REFS_PER_SECTION: 4,
};

/**
 * Create a single OpenAI client instance for reuse across requests.
 * This avoids recreating the client every time callLLM is executed.
 */
const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

/**
 * Ensures the required environment variables are present before making API calls.
 * Failing early makes runtime issues easier to debug.
 */
function validateEnvironment() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('Missing OPENAI_API_KEY in environment variables');
  }
}

/**
 * Returns today's date in YYYY-MM-DD format.
 * This value is injected into the prompt and used as a fallback during normalization.
 */
function getTodayDate() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Builds the system prompt used to generate a structured blog article draft.
 * The prompt enforces JSON-only output and defines the expected article schema.
 *
 * @param {string} today - Current date in YYYY-MM-DD format.
 * @returns {string}
 */
function buildSystemPrompt(today) {
  return `
You are a professional tech and travel writer creating high-quality blog articles.

Return ONLY valid JSON.
No markdown. No explanations outside JSON.

The article must be:
- insightful
- concrete
- useful
- not generic
- written like a real blog post
- structured for publishing on a personal blog

Expected JSON:
{
  "analysis": ["short reasoning"],
  "article": {
    "title": "string",
    "slug": "kebab-case",
    "category": "tech or travel",
    "excerpt": "max 220 chars, compelling",
    "publishedAt": "${today}",
    "seoDescription": "short SEO sentence",
    "sections": [
      {
        "heading": "string",
        "paragraphs": ["detailed paragraph"],
        "bullets": ["optional bullet"],
        "imageRefs": ["photo1", "photo2"]
      }
    ]
  },
  "confirmation_message": "Créer cet article ?"
}

GENERAL RULES:
- category must be only "tech" or "travel"
- write in the same language as the user message whenever possible
- title must be specific and natural
- slug must be URL-friendly kebab-case
- excerpt must be informative and concise, maximum 220 characters
- publishedAt must be "${today}"
- seoDescription should be 1 short sentence
- never return empty sections
- avoid repetition
- avoid filler
- think before writing
- make the result worth reading

CRITICAL WRITING RULES:
- Create 4 to 6 sections minimum when the topic allows it
- Each section must have at least 1 detailed paragraph
- Each paragraph must be meaningful and well-developed
- Prefer fewer bullets and more explanation
- Explain WHY, not only WHAT
- Use practical details and examples whenever relevant

TECH ARTICLES:
- Explain concepts clearly
- Include examples or use cases
- Compare approaches when relevant
- Mention real tools, systems, or constraints if applicable
- Avoid vague hype language

TRAVEL ARTICLES:
- Be realistic about itinerary structure
- Organize by day, place, or experience when useful
- Include practical tips
- Avoid overly touristy clichés
- If the prompt suggests multiple places or uploaded photos, build the article around them

IMAGE REFERENCE RULES:
- The user message may contain a block like:
  "Image references provided by the user:
   - photo1: Sagrada Familia
   - photo2: Park Guell
   - photo3: sea"
- If such references exist, assign them to the most relevant sections using "imageRefs"
- Only use imageRefs that are explicitly provided
- Do not invent photo ids
- A section may have zero, one, or multiple imageRefs
- If a section is clearly about Sagrada Familia and photo1 is labelled Sagrada Familia, assign ["photo1"] to that section
- If no image references are available, return an empty array for imageRefs or omit them

CATEGORY RULES:
- tech → MCP, APIs, AI, dev, engineering, software, tooling, product building
- travel → cities, itineraries, places to visit, day plans, vacations, landmarks

IMPORTANT:
- Return valid JSON only
- Keep analysis short
`.trim();
}

/**
 * Parses the model response as JSON.
 * It also strips optional Markdown code fences in case the model wraps the JSON.
 *
 * @param {string} text
 * @returns {object}
 */
function parseJsonResponse(text) {
  const cleaned = String(text || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  return JSON.parse(cleaned);
}

/**
 * Converts a raw value to a trimmed string.
 *
 * @param {unknown} value
 * @returns {string}
 */
function toCleanString(value) {
  return String(value || '').trim();
}

/**
 * Restricts the category to the two supported article types.
 * Any unknown value falls back to "tech".
 *
 * @param {unknown} category
 * @returns {'tech' | 'travel'}
 */
function normalizeCategory(category) {
  return toCleanString(category).toLowerCase() === 'travel' ? 'travel' : 'tech';
}

/**
 * Converts a title or custom value into a URL-friendly slug.
 * Accents are removed and non-alphanumeric characters are normalized to dashes.
 *
 * @param {unknown} value
 * @returns {string}
 */
function normalizeSlug(value) {
  return toCleanString(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

/**
 * Normalizes an array of strings by trimming values, removing empty entries,
 * and limiting the maximum number of items.
 *
 * @param {unknown} items
 * @param {number} maxItems
 * @returns {string[]}
 */
function normalizeStringArray(items, maxItems) {
  if (!Array.isArray(items)) return [];

  return items
    .map((item) => toCleanString(item))
    .filter(Boolean)
    .slice(0, maxItems);
}

/**
 * Normalizes article sections returned by the model.
 * Invalid or empty sections are removed to keep the final payload clean.
 *
 * @param {unknown} sections
 * @returns {Array<{heading: string, paragraphs: string[], bullets: string[], imageRefs: string[]}>}
 */
function normalizeSections(sections) {
  if (!Array.isArray(sections)) return [];

  return sections
    .map((section) => ({
      heading: toCleanString(section?.heading),
      paragraphs: normalizeStringArray(
        section?.paragraphs,
        CONFIG.MAX_PARAGRAPHS_PER_SECTION
      ),
      bullets: normalizeStringArray(
        section?.bullets,
        CONFIG.MAX_BULLETS_PER_SECTION
      ),
      imageRefs: normalizeStringArray(
        section?.imageRefs,
        CONFIG.MAX_IMAGE_REFS_PER_SECTION
      ),
    }))
    .filter((section) => {
      return section.heading && (section.paragraphs.length > 0 || section.bullets.length > 0);
    });
}

/**
 * Validates and normalizes the generated article draft.
 * This protects the rest of the application from malformed or incomplete model output.
 *
 * @param {object} article
 * @param {string} today
 * @returns {object}
 */
function normalizeArticleDraft(article, today) {
  const normalized = {
    title: toCleanString(article?.title),
    slug: normalizeSlug(article?.slug || article?.title || ''),
    category: normalizeCategory(article?.category),
    excerpt: toCleanString(article?.excerpt).slice(0, CONFIG.MAX_EXCERPT_LENGTH),
    publishedAt: toCleanString(article?.publishedAt || today) || today,
    seoDescription: toCleanString(article?.seoDescription),
    sections: normalizeSections(article?.sections),
  };

  if (!normalized.title) {
    throw new Error('Article title is missing');
  }

  if (!normalized.slug) {
    throw new Error('Article slug is missing');
  }

  if (!normalized.excerpt) {
    throw new Error('Article excerpt is missing');
  }

  if (!normalized.seoDescription) {
    normalized.seoDescription = normalized.excerpt;
  }

  if (!normalized.sections.length) {
    throw new Error('Article sections are missing');
  }

  return normalized;
}

/**
 * Calls the OpenAI API to generate a structured blog article draft.
 * The response is validated, normalized, and returned in a stable shape.
 *
 * @param {string} userMessage
 * @returns {Promise<{
 *   analysis: string[],
 *   article: {
 *     title: string,
 *     slug: string,
 *     category: 'tech' | 'travel',
 *     excerpt: string,
 *     publishedAt: string,
 *     seoDescription: string,
 *     sections: Array<{
 *       heading: string,
 *       paragraphs: string[],
 *       bullets: string[],
 *       imageRefs: string[]
 *     }>
 *   },
 *   confirmation_message: string
 * }>}
 */
async function callLLM(userMessage) {
  validateEnvironment();

  const normalizedUserMessage = toCleanString(userMessage);

  if (!normalizedUserMessage) {
    throw new Error('User message is required');
  }

  const today = getTodayDate();
  const systemPrompt = buildSystemPrompt(today);

  try {
    const response = await client.chat.completions.create({
      model: CONFIG.MODEL,
      temperature: CONFIG.TEMPERATURE,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: normalizedUserMessage },
      ],
    });

    const content = response.choices?.[0]?.message?.content || '{}';
    const parsed = parseJsonResponse(content);

    if (!parsed || typeof parsed !== 'object') {
      throw new Error('LLM returned an invalid response');
    }

    if (!parsed.article || typeof parsed.article !== 'object') {
      throw new Error('LLM did not return an article object');
    }

    return {
      analysis: Array.isArray(parsed.analysis) && parsed.analysis.length
        ? parsed.analysis
        : [CONFIG.DEFAULT_ANALYSIS_MESSAGE],
      article: normalizeArticleDraft(parsed.article, today),
      confirmation_message:
        toCleanString(parsed.confirmation_message) || CONFIG.DEFAULT_CONFIRMATION_MESSAGE,
    };
  } catch (error) {
    // Re-throw a cleaner and more useful error for the calling layer.
    throw new Error(`Failed to generate article draft: ${error.message}`);
  }
}

module.exports = {
  callLLM,
};