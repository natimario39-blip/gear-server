// GEAR FURNITURE STUDIO — AI helper (Google Gemini), server side only.
// The API key lives in the server environment (GEMINI_API_KEY) and never reaches the app or the APK.
// Requests are plain REST calls to generateContent; the provider sits behind two functions (chat, photoToDesign)
// so another model or provider can be swapped in without touching the app.
'use strict';
const G = (() => { try { return require('./core.js'); } catch (e) { return require('../src/core.js'); } })();

const DESCR = {
  wardrobe: 'hinged-door wardrobe / closet', wardrobe_sliding: 'sliding-door wardrobe', kitchen_base: 'kitchen base (floor) cabinet',
  kitchen_wall: 'kitchen wall (upper) cabinet', tv_stand: 'TV stand / TV unit', bookshelf: 'open bookshelf / shelving', shoe_rack: 'shoe rack / shoe cabinet',
  office_desk: 'office desk', dining_table: 'dining table', coffee_table: 'coffee table', chair: 'chair', bed_frame: 'bed frame', drawer_chest: 'chest of drawers / dresser',
  bathroom_vanity: 'bathroom vanity', shop_counter: 'shop counter', display_cabinet: 'display cabinet (glass doors)', shaped_table: 'table with a curved / oval / shaped top',
  door_leaf: 'room door leaf', door_frame: 'door frame', window_frame: 'window frame', free_panel: 'single shaped board', custom: 'other cabinet'
};
const clamp = (v, lo, hi, dflt) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt; };

function extractJson(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw Object.assign(new Error('AI answer had no JSON'), { code: 'ai_bad_answer' });
  return JSON.parse(s.slice(a, b + 1));
}

/** Turn the model's guess into safe design parameters. Sizes are scaled to the one measurement the user gave. */
function normaliseDesign(raw, known) {
  const cats = G.CATEGORIES.map(c => c[0]);
  const category = cats.includes(raw.category) ? raw.category : 'custom';
  const def = G.categoryDefaults(category).params;
  let W = clamp(raw.width_mm, 100, 6000, def.W), H = clamp(raw.height_mm, 10, 3500, def.H), D = clamp(raw.depth_mm, 10, 2500, def.D);
  let scaled = false;
  if (known && Number(known.mm) > 0) {
    const ref = known.kind === 'width' ? W : known.kind === 'depth' ? D : H, k = Number(known.mm) / (ref || 1);
    if (Number.isFinite(k) && k > 0.05 && k < 20) { W *= k; H *= k; D *= k; scaled = true; }
  }
  const r5 = v => Math.round(v / 5) * 5;
  const out = {
    category, W: r5(W), H: r5(H), D: r5(D),
    doors: Math.round(clamp(raw.doors, 0, 12, 0)), drawers: Math.round(clamp(raw.drawers, 0, 20, 0)), shelves: Math.round(clamp(raw.shelves, 0, 20, 0)),
    sections: Math.round(clamp(raw.sections, 1, 8, 1)), doorType: ['hinged', 'sliding', 'none'].includes(raw.door_type) ? raw.door_type : 'hinged',
    glass: !!raw.glass_doors, legs: !!raw.has_legs, colour: String(raw.colour || raw.color || '').slice(0, 60),
    notes: String(raw.notes || '').slice(0, 500), confidence: clamp(raw.confidence, 0, 1, 0.5), scaled
  };
  if (out.doorType === 'sliding' && category === 'wardrobe') out.category = 'wardrobe_sliding';
  return out;
}

function createAI(opts) {
  opts = opts || {};
  const apiKey = opts.apiKey, model = opts.model || 'gemini-flash-latest';
  const base = (opts.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const fetchImpl = opts.fetch || globalThis.fetch, timeoutMs = opts.timeoutMs || 45000;
  const enabled = !!apiKey;

  async function generate(parts, temperature, json) {
    if (!enabled) throw Object.assign(new Error('AI is not configured'), { code: 'ai_not_configured' });
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: Object.assign({ temperature: temperature == null ? 0.3 : temperature, maxOutputTokens: 8192 }, json ? { responseMimeType: 'application/json' } : {}) })
      });
    } catch (e) { throw Object.assign(new Error('AI service unreachable'), { code: 'ai_unreachable' }); }
    finally { clearTimeout(timer); }
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) throw Object.assign(new Error('AI quota reached'), { code: 'ai_busy' });
    if (!res.ok) throw Object.assign(new Error((data.error && data.error.message) || 'AI error ' + res.status), { code: 'ai_failed' });
    const cand = (data.candidates || [])[0];
    const text = cand && cand.content && (cand.content.parts || []).map(p => p.text || '').join('').trim();
    if (!text) throw Object.assign(new Error('AI gave no answer' + (cand && cand.finishReason ? ' (' + cand.finishReason + ')' : '')), { code: 'ai_bad_answer' });
    return text;
  }

  async function chat(messages, context, lang) {
    const am = lang === 'am' || lang === 'ti';
    const sys = `You are the assistant inside GEAR FURNITURE STUDIO, an app for furniture workshops in Ethiopia (MDF, melamine, plywood, solid wood; prices in ETB; sizes in mm).
Help with furniture design, cutting, edge banding, hardware (hinges, slides, handles), costing, VAT, production and running the workshop.
Be practical and short (under 180 words). Use numbers from the project data when they are given; never invent prices or stock that are not in the data — say what is missing instead.
${am ? 'Answer only in Amharic. Do not mix English words into the Amharic text.' : 'Answer in clear, simple English.'}`;
    const hist = (Array.isArray(messages) ? messages : []).slice(-12).map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${String(m.text || '').slice(0, 2000)}`).join('\n');
    const ctx = context ? `\n\nCurrent project data (JSON):\n${JSON.stringify(context).slice(0, 12000)}` : '';
    return generate([{ text: `${sys}${ctx}\n\nConversation so far:\n${hist}\n\nAssistant:` }], 0.4);
  }

  async function photoToDesign(imageB64, mime, known, note, lang) {
    const am = lang === 'am' || lang === 'ti';
    const list = G.CATEGORIES.map(c => `"${c[0]}" = ${DESCR[c[0]] || c[0]}`).join('; ');
    const prompt = `Look at this photo of a piece of furniture and describe it so a workshop can rebuild it.
Return ONLY one JSON object, no other text, with these keys:
{"category": one of the ids below, "width_mm": number, "height_mm": number, "depth_mm": number, "sections": number of vertical compartments, "doors": number, "drawers": number, "shelves": number of visible shelves per section, "door_type": "hinged" | "sliding" | "none", "glass_doors": true/false, "has_legs": true/false, "colour": short colour / finish name, "notes": ${am ? 'one or two short sentences in Amharic only' : 'one or two short sentences'} about anything that the numbers do not capture, "confidence": 0 to 1}
Category ids: ${list}.
Estimate sizes from typical furniture proportions.${known && known.mm ? ` The user measured the ${known.kind || 'height'}: ${Number(known.mm)} mm — use it as the scale.` : ' No measurement was given, so sizes are rough.'}${note ? ` The user adds: ${String(note).slice(0, 300)}` : ''}`;
    const text = await generate([{ text: prompt }, { inline_data: { mime_type: mime || 'image/jpeg', data: imageB64 } }], 0.2, true);
    let raw;
    try { raw = extractJson(text); } catch (e) { throw Object.assign(new Error('AI answer could not be read'), { code: 'ai_bad_answer' }); }
    return normaliseDesign(raw, known);
  }

  return { enabled, model, chat, photoToDesign, generate };
}

module.exports = { createAI, normaliseDesign, extractJson };
