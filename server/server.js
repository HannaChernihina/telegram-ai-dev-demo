// server/server.js

const express = require('express');
const axios = require('axios');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env') });

const { callLLM } = require('./llm');
const { publishArticle, deleteArticleByTitle } = require('./tools');

const app = express();

/**
 * Centralized runtime configuration.
 * Keeping all environment-based settings in one place makes the file easier to maintain.
 */
const CONFIG = {
  PORT: Number(process.env.PORT) || 3000,
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || '',
  MAX_PROCESSED_MESSAGES: 1000,
  MAX_PENDING_IMAGES: 10,
  TELEGRAM_API_BASE_URL: 'https://api.telegram.org',
};

/**
 * In-memory application state.
 * This is acceptable for a small MVP bot, but for production scaling in 2026
 * this should move to Redis or another persistent/shared store.
 */
const state = {
  pendingDrafts: new Map(),
  pendingDeletes: new Map(),
  pendingImages: new Map(),
  pendingPhotoArticleFlows: new Map(),
  processedMessages: new Set(),
};

app.use(express.json());

/**
 * Translation dictionary for all bot-facing messages.
 * Templates use {{variable}} placeholders that are interpolated at runtime.
 */
const TRANSLATIONS = {
  fr: {
    greeting: [
      '👋 Bonjour !',
      '',
      'Que veux-tu faire ?',
      '',
      'Par exemple :',
      '• écrire un article tech sur MCP',
      '• écrire un guide travel sur Amsterdam',
      '• écrire un article avec photos',
      '• supprimer un article existant',
    ].join('\n'),
    noDraft: 'ℹ️ Aucun brouillon en attente.',
    nothingToCancel: 'ℹ️ Rien à annuler.',
    deleteCancelled: '❌ Suppression annulée.',
    draftCancelled: '❌ Brouillon annulé.',
    deleteDetected: [
      '⚠️ Demande de suppression détectée.',
      '',
      'Titre: {{title}}',
      '',
      'Confirmer la suppression ?',
      'Réponds: YES / NO',
    ].join('\n'),
    deleted: [
      '🗑️ Article supprimé',
      '',
      'Titre: {{title}}',
      'Slug: {{slug}}',
    ].join('\n'),
    published: [
      '✅ Article publié',
      '',
      'Titre: {{title}}',
      'Catégorie: {{category}}',
      'Slug: {{slug}}',
    ].join('\n'),
    publishFailed: '❌ Échec de publication: {{error}}',
    deleteFailed: '❌ Échec de suppression: {{error}}',
    invalidDraft: '❌ Le modèle n’a pas retourné de brouillon valide.',
    generationFailed: '❌ Erreur pendant la génération: {{error}}',
    draftTitle: '📝 Brouillon généré:',
    analysis: '🧠 Analyse:',
    title: 'Titre',
    slug: 'Slug',
    category: 'Catégorie',
    date: 'Date',
    summary: 'Résumé',
    sections: 'Sections',
    imageHints: 'Photos liées',
    confirmCreate: 'Créer cet article ?',
    replyYesNo: 'Réponds: YES / NO',
    replyNewTopic:
      'Si tu envoies un nouveau sujet au lieu de YES, je générerai un nouveau brouillon.',
    photoFlowStart: [
      '📷 Parfait. On va créer un article avec photos.',
      '',
      'Étape 1 : envoie-moi le sujet de l’article.',
      '',
      'Ensuite :',
      '• envoie les photos avec une courte description',
      '• la première photo servira de couverture',
      '• les autres seront placées dans les sections correspondantes',
      '',
      'Quand tu as terminé, envoie : prêt',
    ].join('\n'),
    photoFlowNeedTopic: [
      '📝 Très bien. Maintenant envoie le sujet de l’article.',
      '',
      'Exemple :',
      '• 3 jours à Paris',
      '• Week-end à Barcelone',
      '• Itinéraire à Amsterdam',
    ].join('\n'),
    photoFlowTopicSaved: [
      '✅ Sujet enregistré.',
      '',
      'Sujet : {{topic}}',
      '',
      'Maintenant envoie les photos avec une courte description.',
      'Rappel : la première photo sera utilisée comme image de couverture.',
      '',
      'Quand tu as fini, envoie : prêt',
    ].join('\n'),
    photoSavedContinue:
      '📷 Photo enregistrée. Tu peux continuer à envoyer d’autres photos, puis écrire : prêt',
    photoSavedTopicNext:
      '📷 Photo enregistrée. Maintenant envoie le sujet de l’article.',
    photoFlowReadyToGenerate: [
      '✅ J’ai bien reçu les éléments.',
      '',
      'Sujet : {{topic}}',
      'Photos : {{count}}',
      '',
      'Je génère maintenant le brouillon...',
    ].join('\n'),
    photoFlowMissingTopic: 'ℹ️ Il manque encore le sujet de l’article.',
    photoFlowMissingPhotos:
      'ℹ️ Il manque encore les photos. Envoie au moins une photo, puis écris : prêt',
    photoFlowCancelled: '❌ Création d’article avec photos annulée.',
    noAnalysisFallback: '→ Aucun détail.',
  },

  ru: {
    greeting: [
      '👋 Привет!',
      '',
      'Что ты хочешь сделать?',
      '',
      'Например:',
      '• написать tech-статью про MCP',
      '• написать travel-гайд по Амстердаму',
      '• написать статью с фото',
      '• удалить существующую статью',
    ].join('\n'),
    noDraft: 'ℹ️ Нет черновика в ожидании.',
    nothingToCancel: 'ℹ️ Нечего отменять.',
    deleteCancelled: '❌ Удаление отменено.',
    draftCancelled: '❌ Черновик отменён.',
    deleteDetected: [
      '⚠️ Обнаружен запрос на удаление.',
      '',
      'Заголовок: {{title}}',
      '',
      'Подтвердить удаление?',
      'Ответь: YES / NO',
    ].join('\n'),
    deleted: [
      '🗑️ Статья удалена',
      '',
      'Заголовок: {{title}}',
      'Slug: {{slug}}',
    ].join('\n'),
    published: [
      '✅ Статья опубликована',
      '',
      'Заголовок: {{title}}',
      'Категория: {{category}}',
      'Slug: {{slug}}',
    ].join('\n'),
    publishFailed: '❌ Ошибка публикации: {{error}}',
    deleteFailed: '❌ Ошибка удаления: {{error}}',
    invalidDraft: '❌ Модель не вернула валидный черновик.',
    generationFailed: '❌ Ошибка во время генерации: {{error}}',
    draftTitle: '📝 Черновик сгенерирован:',
    analysis: '🧠 Анализ:',
    title: 'Заголовок',
    slug: 'Slug',
    category: 'Категория',
    date: 'Дата',
    summary: 'Краткое описание',
    sections: 'Секции',
    imageHints: 'Связанные фото',
    confirmCreate: 'Создать эту статью?',
    replyYesNo: 'Ответь: YES / NO',
    replyNewTopic:
      'Если вместо YES ты отправишь новую тему, я создам новый черновик.',
    photoFlowStart: [
      '📷 Отлично. Давай создадим статью с фото.',
      '',
      'Шаг 1: пришли тему статьи.',
      '',
      'Дальше:',
      '• пришли фото с коротким описанием',
      '• первое фото станет обложкой статьи',
      '• остальные фото будут вставлены в подходящие секции',
      '',
      'Когда закончишь, напиши: готово',
    ].join('\n'),
    photoFlowNeedTopic: [
      '📝 Хорошо. Теперь пришли тему статьи.',
      '',
      'Например:',
      '• 3 дня в Париже',
      '• Уикенд в Барселоне',
      '• Маршрут по Амстердаму',
    ].join('\n'),
    photoFlowTopicSaved: [
      '✅ Тема сохранена.',
      '',
      'Тема: {{topic}}',
      '',
      'Теперь отправь фото с коротким описанием.',
      'Напоминание: первое фото будет использоваться как обложка статьи.',
      '',
      'Когда закончишь, напиши: готово',
    ].join('\n'),
    photoSavedContinue:
      '📷 Фото сохранено. Можешь отправить ещё фото, а потом написать: готово',
    photoSavedTopicNext: '📷 Фото сохранено. Теперь пришли тему статьи.',
    photoFlowReadyToGenerate: [
      '✅ Я получила материалы.',
      '',
      'Тема: {{topic}}',
      'Фото: {{count}}',
      '',
      'Сейчас сгенерирую черновик...',
    ].join('\n'),
    photoFlowMissingTopic: 'ℹ️ Пока не хватает темы статьи.',
    photoFlowMissingPhotos:
      'ℹ️ Пока не хватает фото. Отправь хотя бы одно фото, потом напиши: готово',
    photoFlowCancelled: '❌ Создание статьи с фото отменено.',
    noAnalysisFallback: '→ Нет деталей.',
  },

  en: {
    greeting: [
      '👋 Hello!',
      '',
      'What would you like to do?',
      '',
      'For example:',
      '• write a tech article about MCP',
      '• write a travel guide about Amsterdam',
      '• write an article with photos',
      '• delete an existing article',
    ].join('\n'),
    noDraft: 'ℹ️ No draft pending.',
    nothingToCancel: 'ℹ️ Nothing to cancel.',
    deleteCancelled: '❌ Deletion cancelled.',
    draftCancelled: '❌ Draft cancelled.',
    deleteDetected: [
      '⚠️ Delete request detected.',
      '',
      'Title: {{title}}',
      '',
      'Confirm deletion?',
      'Reply: YES / NO',
    ].join('\n'),
    deleted: [
      '🗑️ Article deleted',
      '',
      'Title: {{title}}',
      'Slug: {{slug}}',
    ].join('\n'),
    published: [
      '✅ Article published',
      '',
      'Title: {{title}}',
      'Category: {{category}}',
      'Slug: {{slug}}',
    ].join('\n'),
    publishFailed: '❌ Publish failed: {{error}}',
    deleteFailed: '❌ Delete failed: {{error}}',
    invalidDraft: '❌ The model did not return a valid draft.',
    generationFailed: '❌ Generation error: {{error}}',
    draftTitle: '📝 Draft generated:',
    analysis: '🧠 Analysis:',
    title: 'Title',
    slug: 'Slug',
    category: 'Category',
    date: 'Date',
    summary: 'Summary',
    sections: 'Sections',
    imageHints: 'Linked photos',
    confirmCreate: 'Create this article?',
    replyYesNo: 'Reply: YES / NO',
    replyNewTopic:
      'If you send a new topic instead of YES, I will generate a new draft.',
    photoFlowStart: [
      '📷 Great. Let’s create an article with photos.',
      '',
      'Step 1: send me the article topic.',
      '',
      'Then:',
      '• send photos with a short description',
      '• the first photo will be used as the cover image',
      '• the other photos will be placed in the matching sections',
      '',
      'When you are done, send: done',
    ].join('\n'),
    photoFlowNeedTopic: [
      '📝 Great. Now send me the article topic.',
      '',
      'Examples:',
      '• 3 days in Paris',
      '• Weekend in Barcelona',
      '• Amsterdam itinerary',
    ].join('\n'),
    photoFlowTopicSaved: [
      '✅ Topic saved.',
      '',
      'Topic: {{topic}}',
      '',
      'Now send the photos with a short description.',
      'Reminder: the first photo will be used as the article cover.',
      '',
      'When you are done, send: done',
    ].join('\n'),
    photoSavedContinue:
      '📷 Photo saved. You can send more photos, then type: done',
    photoSavedTopicNext: '📷 Photo saved. Now send the article topic.',
    photoFlowReadyToGenerate: [
      '✅ I received the materials.',
      '',
      'Topic: {{topic}}',
      'Photos: {{count}}',
      '',
      'Generating the draft now...',
    ].join('\n'),
    photoFlowMissingTopic: 'ℹ️ The article topic is still missing.',
    photoFlowMissingPhotos:
      'ℹ️ Photos are still missing. Send at least one photo, then type: done',
    photoFlowCancelled: '❌ Photo article creation cancelled.',
    noAnalysisFallback: '→ No details.',
  },
};

/**
 * Replaces {{placeholders}} inside translation templates.
 * This keeps dynamic message generation readable and centralized.
 */
function interpolate(template, vars = {}) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (_, key) => {
    return vars[key] != null ? String(vars[key]) : '';
  });
}

/**
 * Returns a localized message for the given language and key.
 * If the key is missing in the chosen language, it falls back to English.
 */
function t(lang, key, vars = {}) {
  const dictionary = TRANSLATIONS[lang] || TRANSLATIONS.en;
  const fallbackDictionary = TRANSLATIONS.en;
  const template = dictionary[key] ?? fallbackDictionary[key] ?? '';

  return interpolate(template, vars);
}

/**
 * Performs lightweight language detection based on simple heuristics.
 * This is not a full language classifier, but it is good enough for this bot flow.
 */
function detectLanguage(text) {
  const value = String(text || '').trim().toLowerCase();

  if (/[а-яёіїєґ]/i.test(value)) {
    return 'ru';
  }

  const frenchHints = [
    'bonjour',
    'salut',
    'coucou',
    'bonsoir',
    'supprime',
    'supprimer',
    'article',
    'écris',
    'écrire',
    'rédige',
    'crée',
    'créer',
    'guide',
    'voyage',
    'jour',
    'photo',
    'avec',
    'sur',
    'pour',
    'prêt',
    'pret',
  ];

  if (frenchHints.some((hint) => value.includes(hint))) {
    return 'fr';
  }

  return 'en';
}

/**
 * Safely converts any value to a trimmed string.
 */
function toCleanString(value) {
  return String(value || '').trim();
}

/**
 * Returns the best Telegram photo variant.
 * Telegram sends photo sizes from smaller to larger, so the last one is typically the best.
 */
function getBestPhotoSize(photoArray = []) {
  if (!Array.isArray(photoArray) || photoArray.length === 0) {
    return null;
  }

  return photoArray[photoArray.length - 1];
}

/**
 * Stores the incoming photo in memory for the current chat.
 * Only the latest N images are kept to prevent unbounded memory growth.
 */
function storeIncomingPhoto(chatId, message) {
  const bestPhoto = getBestPhotoSize(message.photo);

  if (!bestPhoto) {
    return;
  }

  const existingImages = state.pendingImages.get(chatId) || [];
  const imageItem = {
    ref: `photo${existingImages.length + 1}`,
    fileId: bestPhoto.file_id,
    width: bestPhoto.width,
    height: bestPhoto.height,
    caption: toCleanString(message.caption),
    messageId: message.message_id,
    date: message.date,
  };

  const updatedImages = [...existingImages, imageItem].slice(-CONFIG.MAX_PENDING_IMAGES);

  state.pendingImages.set(chatId, updatedImages);

  console.log('📷 Stored image for chat:', chatId, `(${updatedImages.length} image(s))`);
}

/**
 * Marks a Telegram message as processed and keeps the in-memory set bounded.
 * This helps avoid duplicate processing for repeated webhook deliveries.
 */
function markMessageAsProcessed(messageId) {
  if (!messageId) {
    return;
  }

  state.processedMessages.add(messageId);

  if (state.processedMessages.size > CONFIG.MAX_PROCESSED_MESSAGES) {
    const firstValue = state.processedMessages.values().next().value;

    if (firstValue) {
      state.processedMessages.delete(firstValue);
    }
  }
}

/**
 * Checks whether the message was already handled.
 */
function isDuplicateMessage(messageId) {
  return Boolean(messageId && state.processedMessages.has(messageId));
}

/**
 * Parses delete commands in supported languages and extracts the target article title.
 */
function parseDeleteCommand(text) {
  const value = toCleanString(text);

  const patterns = [
    /^delete article\s+(.+)$/i,
    /^delete\s+article\s+(.+)$/i,
    /^remove article\s+(.+)$/i,
    /^supprime l['’]article\s+(.+)$/i,
    /^supprimer l['’]article\s+(.+)$/i,
    /^удали статью\s+(.+)$/i,
    /^удалить статью\s+(.+)$/i,
  ];

  for (const pattern of patterns) {
    const match = value.match(pattern);

    if (match?.[1]) {
      return match[1].trim().replace(/^["']|["']$/g, '');
    }
  }

  return null;
}

/**
 * Detects whether the user wants to start the "article with photos" flow.
 */
function parsePhotoArticleStartCommand(text) {
  const value = toCleanString(text).toLowerCase();

  const patterns = [
    /^write an article with photos?$/i,
    /^create an article with photos?$/i,
    /^write article with photos?$/i,
    /^écris un article avec photos?$/i,
    /^écris un article avec des photos?$/i,
    /^crée un article avec photos?$/i,
    /^crée un article avec des photos?$/i,
    /^écrire un article avec photos?$/i,
    /^написать статью с фото$/i,
    /^создать статью с фото$/i,
    /^сделай статью с фото$/i,
  ];

  return patterns.some((pattern) => pattern.test(value));
}

/**
 * Detects the completion keyword used in the photo flow.
 */
function isFlowDoneCommand(text) {
  const value = toCleanString(text).toLowerCase();

  return [
    'done',
    'ready',
    'go',
    'prêt',
    'pret',
    'terminé',
    'termine',
    'готово',
    'готова',
  ].includes(value);
}

/**
 * Detects whether the message is a greeting.
 * This enables a simple onboarding response without invoking the LLM.
 */
function isGreeting(text) {
  const normalized = toCleanString(text)
    .toLowerCase()
    .replace(/[!?.,;:()"'`´]+/g, '')
    .replace(/\s+/g, ' ');

  const greetings = new Set([
    'hi',
    'hello',
    'hey',
    'bonjour',
    'salut',
    'coucou',
    'bonsoir',
    'привет',
    'здравствуй',
    'здравствуйте',
  ]);

  if (greetings.has(normalized)) {
    return true;
  }

  const greetingPrefixes = [
    'hi ',
    'hello ',
    'hey ',
    'bonjour ',
    'salut ',
    'coucou ',
    'bonsoir ',
    'привет ',
    'здравствуй ',
    'здравствуйте ',
  ];

  return greetingPrefixes.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Detects positive confirmation messages in supported languages.
 */
function isYes(text) {
  return ['yes', 'y', 'oui', 'ok', 'go', 'publish', 'run', 'да'].includes(text);
}

/**
 * Detects negative or cancellation messages in supported languages.
 */
function isNo(text) {
  return ['no', 'n', 'non', 'cancel', 'stop', 'нет'].includes(text);
}

/**
 * Returns the greeting message for the detected language.
 */
function formatGreetingMessage(lang) {
  return t(lang, 'greeting');
}

/**
 * Enhances the LLM input with user-provided image references.
 * This allows the model to assign images to relevant sections.
 */
function buildPhotoAwarePrompt(messageText, images) {
  if (!Array.isArray(images) || images.length === 0) {
    return messageText;
  }

  const lines = images.map((img, index) => {
    const label = img.caption || `image ${index + 1}`;
    return `- ${img.ref}: ${label}`;
  });

  return [
    messageText,
    '',
    'Image references provided by the user:',
    ...lines,
    '',
    'The first image should be considered as the article cover when relevant.',
    'If relevant, assign these image references to the matching sections of the article.',
    'Use them semantically based on their captions.',
  ].join('\n');
}

/**
 * Clears the current photo-based article flow and associated images for a chat.
 */
function clearPhotoFlow(chatId) {
  state.pendingPhotoArticleFlows.delete(chatId);
  state.pendingImages.delete(chatId);
}

/**
 * Formats the draft response sent back to the user before publication.
 * This message summarizes the generated article and asks for confirmation.
 */
function formatDraftMessage(llmResponse, lang = 'fr') {
  const article = llmResponse.article || {};
  const analysis = Array.isArray(llmResponse.analysis) && llmResponse.analysis.length
    ? llmResponse.analysis.map((item) => `→ ${item}`).join('\n')
    : t(lang, 'noAnalysisFallback');

  const sectionCount = Array.isArray(article.sections) ? article.sections.length : 0;
  const imageHintCount = Array.isArray(article.imageHints) ? article.imageHints.length : 0;

  return [
    t(lang, 'analysis'),
    analysis,
    '',
    t(lang, 'draftTitle'),
    `${t(lang, 'title')}: ${article.title || ''}`,
    `${t(lang, 'slug')}: ${article.slug || ''}`,
    `${t(lang, 'category')}: ${article.category || ''}`,
    `${t(lang, 'date')}: ${article.publishedAt || ''}`,
    `${t(lang, 'summary')}: ${article.excerpt || ''}`,
    `${t(lang, 'sections')}: ${sectionCount}`,
    `${t(lang, 'imageHints')}: ${imageHintCount}`,
    '',
    `❓ ${llmResponse.confirmation_message || t(lang, 'confirmCreate')}`,
    t(lang, 'replyYesNo'),
    t(lang, 'replyNewTopic'),
  ].join('\n');
}

/**
 * Sends a plain text Telegram message to the target chat.
 */
async function sendTelegramMessage(chatId, messageText) {
  const url = `${CONFIG.TELEGRAM_API_BASE_URL}/bot${CONFIG.TELEGRAM_BOT_TOKEN}/sendMessage`;

  try {
    await axios.post(url, {
      chat_id: chatId,
      text: messageText,
      disable_web_page_preview: true,
    });

    console.log(`✅ Sent message to chat ${chatId}`);
  } catch (error) {
    console.error('❌ TELEGRAM SEND ERROR:', error.response?.data || error.message || error);
  }
}

/**
 * Generates an article draft using the stored topic and images collected in the photo flow.
 */
async function generateDraftFromTopicAndImages(chatId, topic, lang) {
  const recentImages = state.pendingImages.get(chatId) || [];

  if (!topic) {
    await sendTelegramMessage(chatId, t(lang, 'photoFlowMissingTopic'));
    return;
  }

  if (recentImages.length === 0) {
    await sendTelegramMessage(chatId, t(lang, 'photoFlowMissingPhotos'));
    return;
  }

  await sendTelegramMessage(
    chatId,
    t(lang, 'photoFlowReadyToGenerate', {
      topic,
      count: recentImages.length,
    })
  );

  const llmInput = buildPhotoAwarePrompt(
    topic,
    recentImages.slice(-CONFIG.MAX_PENDING_IMAGES)
  );

  const llmResponse = await callLLM(llmInput);

  if (!llmResponse?.article) {
    await sendTelegramMessage(chatId, t(lang, 'invalidDraft'));
    return;
  }

  llmResponse.article.imageHints = recentImages
    .slice(-CONFIG.MAX_PENDING_IMAGES)
    .map((img) => ({
      ref: img.ref,
      caption: img.caption,
      fileId: img.fileId,
      width: img.width,
      height: img.height,
    }));

  state.pendingDrafts.set(chatId, {
    originalMessage: topic,
    article: llmResponse.article,
  });

  state.pendingPhotoArticleFlows.delete(chatId);

  await sendTelegramMessage(chatId, formatDraftMessage(llmResponse, lang));
}

/**
 * Processes the multi-step photo article flow.
 * Returns true if the message was consumed by the flow and should not continue further.
 */
async function processPhotoFlow(chatId, messageText, lang) {
  const flow = state.pendingPhotoArticleFlows.get(chatId);

  if (!flow) {
    return false;
  }

  const normalizedText = toCleanString(messageText).toLowerCase();

  if (isNo(normalizedText)) {
    clearPhotoFlow(chatId);
    await sendTelegramMessage(chatId, t(lang, 'photoFlowCancelled'));
    return true;
  }

  if (flow.step === 'awaiting_topic') {
    flow.topic = messageText;
    flow.step = 'awaiting_photos';
    state.pendingPhotoArticleFlows.set(chatId, flow);

    await sendTelegramMessage(
      chatId,
      t(lang, 'photoFlowTopicSaved', { topic: flow.topic })
    );

    return true;
  }

  if (flow.step === 'awaiting_photos' || flow.step === 'collecting_photos') {
    if (isFlowDoneCommand(messageText)) {
      await generateDraftFromTopicAndImages(chatId, flow.topic, lang);
      return true;
    }

    await sendTelegramMessage(chatId, t(lang, 'photoSavedContinue'));
    return true;
  }

  return false;
}

/**
 * Publishes the currently pending draft for the chat after user confirmation.
 */
async function handleDraftPublish(chatId, lang, pendingDraft) {
  if (!pendingDraft) {
    await sendTelegramMessage(chatId, t(lang, 'noDraft'));
    return;
  }

  try {
    console.log('📦 Publishing article draft for chat:', chatId);

    const result = await publishArticle(pendingDraft.article);

    state.pendingDrafts.delete(chatId);
    state.pendingImages.delete(chatId);

    await sendTelegramMessage(
      chatId,
      [
        t(lang, 'published', {
          title: result.article.title,
          category: result.article.category,
          slug: result.article.slug,
        }),
        '',
        ...(Array.isArray(result.logs) ? result.logs : []),
        '',
        `🔗 ${result.articleUrl}`,
      ].join('\n')
    );
  } catch (error) {
    console.error('❌ Publish error:', error.message);
    await sendTelegramMessage(chatId, t(lang, 'publishFailed', { error: error.message }));
  }
}

/**
 * Deletes a previously requested article after user confirmation.
 */
async function handleDeleteConfirmation(chatId, lang, pendingDelete) {
  try {
    console.log('🗑️ Deleting article:', pendingDelete.title);

    const result = await deleteArticleByTitle(pendingDelete.title);

    state.pendingDeletes.delete(chatId);

    await sendTelegramMessage(
      chatId,
      [
        t(lang, 'deleted', { title: result.title, slug: result.slug }),
        '',
        ...(Array.isArray(result.logs) ? result.logs : []),
        '',
        `🔗 ${result.blogUrl}`,
      ].join('\n')
    );
  } catch (error) {
    console.error('❌ Delete error:', error.message);
    await sendTelegramMessage(chatId, t(lang, 'deleteFailed', { error: error.message }));
  }
}

/**
 * Generates a new draft from a plain text topic using the LLM.
 */
async function handleDraftGeneration(chatId, lang, messageText) {
  try {
    console.log('🤖 Calling LLM for draft generation...');

    const llmResponse = await callLLM(messageText);

    if (!llmResponse?.article) {
      await sendTelegramMessage(chatId, t(lang, 'invalidDraft'));
      return;
    }

    state.pendingDrafts.set(chatId, {
      originalMessage: messageText,
      article: llmResponse.article,
    });

    await sendTelegramMessage(chatId, formatDraftMessage(llmResponse, lang));
  } catch (error) {
    console.error('❌ Draft generation error:', error.response?.data || error.message || error);
    await sendTelegramMessage(chatId, t(lang, 'generationFailed', { error: error.message }));
  }
}

/**
 * Main message processor.
 * This function orchestrates all user flows: greeting, delete, draft confirmation,
 * photo article creation, and standard LLM draft generation.
 */
async function processMessage(chatId, senderId, messageText) {
  console.log('🧠 processMessage START:', { chatId, senderId, messageText });

  const normalized = toCleanString(messageText).toLowerCase();
  const lang = detectLanguage(messageText);
  const pendingDraft = state.pendingDrafts.get(chatId);
  const pendingDelete = state.pendingDeletes.get(chatId);
  const deleteTitle = parseDeleteCommand(messageText);

  if (await processPhotoFlow(chatId, messageText, lang)) {
    return;
  }

  if (isGreeting(messageText)) {
    await sendTelegramMessage(chatId, formatGreetingMessage(lang));
    return;
  }

  if (parsePhotoArticleStartCommand(messageText)) {
    clearPhotoFlow(chatId);

    state.pendingPhotoArticleFlows.set(chatId, {
      step: 'awaiting_topic',
      topic: '',
    });

    await sendTelegramMessage(chatId, t(lang, 'photoFlowStart'));
    return;
  }

  if (isYes(normalized)) {
    if (pendingDelete) {
      await handleDeleteConfirmation(chatId, lang, pendingDelete);
      return;
    }

    await handleDraftPublish(chatId, lang, pendingDraft);
    return;
  }

  if (isNo(normalized)) {
    if (pendingDelete) {
      state.pendingDeletes.delete(chatId);
      await sendTelegramMessage(chatId, t(lang, 'deleteCancelled'));
      return;
    }

    if (!pendingDraft) {
      await sendTelegramMessage(chatId, t(lang, 'nothingToCancel'));
      return;
    }

    state.pendingDrafts.delete(chatId);
    state.pendingImages.delete(chatId);

    await sendTelegramMessage(chatId, t(lang, 'draftCancelled'));
    return;
  }

  if (deleteTitle) {
    state.pendingDeletes.set(chatId, { title: deleteTitle });

    await sendTelegramMessage(chatId, t(lang, 'deleteDetected', { title: deleteTitle }));
    return;
  }

  await handleDraftGeneration(chatId, lang, messageText);
}

/**
 * Extracts the Telegram message payload from supported update types.
 */
function getTelegramMessageFromUpdate(update) {
  return update?.message || update?.edited_message || update?.channel_post || null;
}

/**
 * Main Telegram webhook endpoint.
 * The response is returned immediately to Telegram, and processing continues asynchronously.
 */
app.post('/webhook', async (req, res) => {
  res.status(200).send('OK');

  console.log('🔥 WEBHOOK HIT');

  try {
    const update = req.body;
    const message = getTelegramMessageFromUpdate(update);

    if (!message) {
      console.log('⚠️ No valid message found in update');
      return;
    }

    const messageId = message.message_id;
    const messageText = toCleanString(message.text || message.caption);
    const chatId = message.chat?.id?.toString();
    const senderId = message.from?.id?.toString();
    const hasPhotos = Array.isArray(message.photo) && message.photo.length > 0;

    if (!chatId) {
      console.log('⚠️ Missing chatId in Telegram message');
      return;
    }

    if (isDuplicateMessage(messageId)) {
      console.log(`⚠️ Duplicate message ignored: ${messageId}`);
      return;
    }

    markMessageAsProcessed(messageId);

    if (hasPhotos) {
      storeIncomingPhoto(chatId, message);
    }

    if (!messageText && hasPhotos) {
      const flow = state.pendingPhotoArticleFlows.get(chatId);
      const lang = detectLanguage(message.caption || '');

      if (flow?.step === 'awaiting_photos' || flow?.step === 'collecting_photos') {
        flow.step = 'collecting_photos';
        state.pendingPhotoArticleFlows.set(chatId, flow);

        await sendTelegramMessage(chatId, t(lang, 'photoSavedContinue'));
        return;
      }

      await sendTelegramMessage(chatId, t(lang, 'photoSavedTopicNext'));
      return;
    }

    if (!messageText) {
      console.log('⚠️ Missing text or caption');
      return;
    }

    await processMessage(chatId, senderId, messageText);
  } catch (error) {
    console.error('❌ WEBHOOK ERROR:', error.response?.data || error.message || error);
  }
});

/**
 * Lightweight health endpoint used for quick server checks.
 */
app.get('/health', (req, res) => {
  res.status(200).send('Server is running');
});

/**
 * Validates critical startup configuration before launching the HTTP server.
 */
function validateStartupConfiguration() {
  if (!CONFIG.TELEGRAM_BOT_TOKEN) {
    console.warn('⚠️ TELEGRAM_BOT_TOKEN is missing. Telegram message sending will fail.');
  }
}

/**
 * Starts the Express server.
 */
function startServer() {
  validateStartupConfiguration();

  app.listen(CONFIG.PORT, () => {
    console.log(`✅ Server is running on port ${CONFIG.PORT}`);
    console.log(`✅ Telegram webhook endpoint: http://localhost:${CONFIG.PORT}/webhook`);
    console.log(`✅ Telegram bot token: ${CONFIG.TELEGRAM_BOT_TOKEN ? 'Set' : 'Not set'}`);
  });
}

startServer();