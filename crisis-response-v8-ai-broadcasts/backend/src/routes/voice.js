/**
 * CrisisGuard Voice Intelligence API
 * Classifies transcripts using Claude AI, falls back to keyword matching.
 */
const express = require('express');
const router  = express.Router();
const { authMiddleware } = require('../middleware/auth');

const TRIGGER_PHRASES = {
  en: ['help','help me','emergency','fire','danger','attack','bleeding',"can't breathe",'cant breathe','chest pain','call police','someone help','save me','911','ambulance','intruder','robbery','im dying','i am dying','please help'],
  hi: ['bachao','madad','aag','khatara','help karo','ambulance','police','koi hai','mujhe bachao'],
  es: ['ayuda','emergencia','fuego','socorro','llama a la policía','ayúdame','me están atacando'],
  fr: ['aidez-moi','urgence','au feu','au secours','appelez la police','à l\'aide'],
  ar: ['مساعدة','نجدة','حريق','طوارئ','ساعدني'],
  zh: ['救命','帮助','火灾','紧急','快来人'],
  de: ['hilfe','notfall','feuer','hilf mir','ruf die polizei'],
  ja: ['助けて','緊急','火事','助け','誰か来て'],
  pt: ['socorro','emergência','fogo','ajuda','me ajuda','chama a polícia'],
  ru: ['помогите','пожар','помощь','экстренный','на помощь'],
};

function localMatch(text) {
  const lower = text.toLowerCase();
  return Object.values(TRIGGER_PHRASES).flat().some(p => lower.includes(p.toLowerCase()));
}

/**
 * POST /api/voice/classify
 */
router.post('/classify', authMiddleware, async (req, res) => {
  const { transcript, language = 'en', room, confidence = 1.0 } = req.body;

  if (!transcript || transcript.trim().length < 2) {
    return res.json({ isEmergency: false, reason: 'Too short' });
  }

  const text       = transcript.trim();
  const hasLocal   = localMatch(text);
  const apiKey     = process.env.ANTHROPIC_API_KEY;
  const hasRealKey = apiKey && apiKey !== 'your_anthropic_api_key_here' && apiKey.startsWith('sk-ant');

  // ── No API key → pure keyword match (still works great) ──────────────────
  if (!hasRealKey) {
    console.log(`🎙️  Voice classify (keyword-only): "${text.substring(0, 50)}" → match=${hasLocal}`);
    return res.json({
      isEmergency: hasLocal,
      type:        hasLocal ? 'panic' : null,
      severity:    hasLocal ? 'high'  : null,
      confidence:  hasLocal ? 0.75    : 0.05,
      title:       hasLocal ? `Voice Emergency — Room ${room || 'Unknown'}` : null,
      description: hasLocal ? text.substring(0, 120) : null,
      detectedLanguage: language,
      reason:      hasLocal ? 'Keyword match' : 'No trigger phrase found',
      fallback:    true,
    });
  }

  // ── AI classification via Claude ──────────────────────────────────────────
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 200,
        system: `You are an emergency detection AI for a hotel crisis response system.
Classify voice transcripts. Respond ONLY with valid JSON matching this exact schema:
{"isEmergency":boolean,"type":"fire"|"medical"|"security"|"accident"|"panic"|"other"|null,"severity":"critical"|"high"|"medium"|"low"|null,"confidence":number,"detectedLanguage":"en"|"hi"|"es"|"fr"|"ar"|"zh"|"de"|"ja"|"pt"|"ru"|"other","title":string|null,"description":string|null,"reason":string}

Rules:
- isEmergency=true for genuine distress calls only (real danger/injury/threat)
- Casual speech, singing, TV, "help me find my keys" = false
- "help", "help me", "bachao", "ayuda" = true if clearly distressed
- confidence 0.0-1.0. Be generous: err toward detecting real emergencies
- title max 55 chars, description max 100 chars, reason max 60 chars`,
        messages: [{
          role: 'user',
          content: `Hotel room ${room || '?'}. Language hint: ${language}. Transcript: "${text}"`,
        }],
      }),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = await response.json();
    const raw  = (data.content?.[0]?.text || '{}').replace(/```json|```/g, '').trim();
    let result;
    try { result = JSON.parse(raw); }
    catch { throw new Error('JSON parse failed: ' + raw.substring(0, 80)); }

    console.log(`🎙️  AI classify: "${text.substring(0, 45)}" → isEmergency=${result.isEmergency}, type=${result.type}, confidence=${result.confidence}`);
    return res.json(result);

  } catch (err) {
    // AI failed → keyword fallback
    console.error('Voice AI error, falling back to keywords:', err.message);
    return res.json({
      isEmergency: hasLocal,
      type:        hasLocal ? 'panic' : null,
      severity:    hasLocal ? 'high'  : null,
      confidence:  hasLocal ? 0.75    : 0.05,
      title:       hasLocal ? `Voice Emergency — Room ${room || 'Unknown'}` : null,
      description: hasLocal ? text.substring(0, 120) : null,
      detectedLanguage: language,
      reason:      hasLocal ? 'Keyword match (AI unavailable)' : 'No trigger (AI unavailable)',
      fallback:    true,
    });
  }
});

router.get('/triggers', authMiddleware, (req, res) => {
  res.json({ triggers: TRIGGER_PHRASES });
});

module.exports = router;
