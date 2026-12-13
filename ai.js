// GEAR FURNITURE STUDIO — AI helper (Google Gemini), server side only.
// The API key lives in the server environment (GEMINI_API_KEY) and never reaches the app or the APK.
// Requests are plain REST calls to generateContent; the provider sits behind two functions (chat, photoToDesign)
// so another model or provider can be swapped in without touching the app.
'use strict';
const G = (() => { try { return require('./core.js'); } catch (e) { return require('../src/core.js'); } })();

const DESCR = {
  kitchen_base: 'kitchen base (floor) cabinet', kitchen_wall: 'kitchen wall (upper) cabinet', kitchen_cabinet: 'kitchen cabinet run with doors and drawers',
  wardrobe: 'hinged-door wardrobe / closet', wardrobe_sliding: 'sliding-door wardrobe', tv_stand: 'TV stand / TV unit', shoe_cabinet: 'shoe rack / shoe cabinet',
  bookshelf: 'open bookshelf / shelving', office_cabinet: 'office cabinet / filing cupboard', bathroom_cabinet: 'bathroom cabinet / vanity',
  display_cabinet: 'display cabinet (glass doors)', bedroom_dresser: 'chest of drawers, dresser, bedside table / nightstand (komodino)', shop_counter: 'shop counter',
  reception_desk: 'reception desk', office_desk: 'office desk', dining_table: 'dining table / coffee table', dining_chair: 'chair', bed_frame: 'bed frame',
  interior_door: 'flush room door leaf', panel_door: 'panelled room door leaf', door_frame: 'door frame', window_frame: 'window frame',
  shaped_table: 'table with a curved / oval / shaped top', free_panel: 'single shaped board', custom: 'other cabinet'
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

  const COMP_SPEC = `"components": every extra part that is NOT a plain box panel, door, drawer or shelf — list ALL of them, even small ones, because a forgotten part makes the price wrong.
  Each component: {"kind": "panel" | "carving" | "upholstery" | "moulding" | "bought" | "leg" | "glass" | "other",
   "name": short name, "qty": number of identical pieces,
   "w_mm": size left-right as seen from the front, "h_mm": size up-down, "t_mm": how far it sticks out (thickness),
   "length_m": total running length in metres (only for moulding / edge strips),
   "method": "cnc" | "router" | "hand" | "bought" | "upholstery",
   "location": "front" | "top" | "back" | "left" | "right" | "headboard" | "footboard" | "base",
   "x": 0..1 position of its centre from left to right on that face, "y": 0..1 position from bottom to top,
   "sponge_mm": sponge thickness (upholstery only), "buttons": number of buttons (upholstery only), "colour": short colour}
  Kinds: "panel" = extra MDF board fixed on the piece (applied overlay, pilaster / column layers, arch, crown board, frame strip);
  "carving" = carved / CNC-cut decorative board; "upholstery" = padded part covered with fabric or leather (count the board behind it);
  "moulding" = bought or routed profile strip; "bought" = ready-made ornament, sticker, applique, metal decoration, lock, special handle;
  "leg" = turned, carved or bought legs; "glass" = glass or mirror; "other" = anything else.`;

  const PIECE_SPEC = list => `{"category": one of the ids below, "name": short name, "width_mm": number, "height_mm": number, "depth_mm": number,
  "sections": number of vertical compartments, "doors": number, "drawers": number, "shelves": number of visible shelves per section,
  "door_type": "hinged" | "sliding" | "none", "glass_doors": true/false, "has_legs": true/false, "colour": short colour / finish name,
  "qty": how many identical copies of this piece are in the photo, "notes": short note,
  ${COMP_SPEC}}
Category ids: ${list}.`;

  function normComp(c) {
    const kinds = ['panel', 'carving', 'upholstery', 'moulding', 'bought', 'leg', 'glass', 'other'];
    const kind = kinds.includes(c.kind) ? c.kind : 'other';
    const meth = ['cnc', 'router', 'hand', 'bought', 'upholstery'].includes(c.method) ? c.method : kind === 'upholstery' ? 'upholstery' : kind === 'carving' ? 'cnc' : ['bought', 'leg', 'glass', 'other'].includes(kind) ? 'bought' : 'router';
    const locs = ['front', 'top', 'back', 'left', 'right', 'headboard', 'footboard', 'base'];
    return { kind, name: String(c.name || kind).slice(0, 60), qty: Math.round(clamp(c.qty, 1, 200, 1)), w: Math.round(clamp(c.w_mm, 0, 6000, 0)), h: Math.round(clamp(c.h_mm, 0, 4000, 0)), t: Math.round(clamp(c.t_mm, 0, 300, 0)),
      len: Math.round(clamp(c.length_m, 0, 200, 0) * 100) / 100, method: meth, loc: locs.includes(c.location) ? c.location : 'front',
      x: c.x == null ? null : clamp(c.x, 0, 1, 0.5), y: c.y == null ? null : clamp(c.y, 0, 1, 0.5), sponge: Math.round(clamp(c.sponge_mm, 0, 200, kind === 'upholstery' ? 40 : 0)), buttons: Math.round(clamp(c.buttons, 0, 500, 0)), colour: String(c.colour || c.color || '').slice(0, 40) };
  }
  function normPiece(raw, known) {
    const d = normaliseDesign(raw, known);
    d.name = String(raw.name || '').slice(0, 60); d.qty = Math.round(clamp(raw.qty, 1, 20, 1));
    d.components = (Array.isArray(raw.components) ? raw.components : []).slice(0, 60).map(normComp);
    return d;
  }

  async function photoToDesign(imageB64, mime, known, note, lang) {
    const am = lang === 'am' || lang === 'ti';
    const list = G.CATEGORIES.map(c => `"${c[0]}" = ${DESCR[c[0]] || c[0]}`).join('; ');
    const prompt = `You help a furniture workshop in Ethiopia rebuild the furniture in this photo and price it exactly.
List EVERY separate piece of furniture in the photo (for example a bed and its two bedside tables are separate pieces; identical pieces can be one entry with "qty").
Do not add the size of neighbouring pieces to a piece: measure each piece on its own.
If a size label is visible (for example "1.50" on a bed means a 150 cm mattress), use it.
Return ONLY one JSON object: {"pieces": [ piece, ... ]} where each piece is
${PIECE_SPEC(list)}
Estimate sizes from typical furniture proportions.${known && known.mm ? ` The user measured the ${known.kind || 'height'} of the main piece: ${Number(known.mm)} mm — use it as the scale.` : ' No measurement was given, so sizes are rough.'}${note ? ` The user adds: ${String(note).slice(0, 300)}` : ''}
${am ? 'Write "name" and "notes" in Amharic only.' : 'Write "name" and "notes" in English.'}`;
    const text = await generate([{ text: prompt }, { inline_data: { mime_type: mime || 'image/jpeg', data: imageB64 } }], 0.2, true);
    let raw;
    try { raw = extractJson(text); } catch (e) { throw Object.assign(new Error('AI answer could not be read'), { code: 'ai_bad_answer' }); }
    const arr = Array.isArray(raw.pieces) && raw.pieces.length ? raw.pieces : [raw];
    // the measurement belongs to the first (main) piece; scale the others by the same factor
    const pieces = [], first = normPiece(arr[0], known);
    pieces.push(first);
    const k0 = first.scaled ? (first.H / (clamp(arr[0].height_mm, 10, 3500, first.H) || 1)) : 1;
    arr.slice(1, 8).forEach(r => { const d = normPiece(r, null); if (first.scaled && Number.isFinite(k0) && k0 > 0.05 && k0 < 20) { d.W = Math.round(d.W * k0 / 5) * 5; d.H = Math.round(d.H * k0 / 5) * 5; d.D = Math.round(d.D * k0 / 5) * 5; d.scaled = true; } pieces.push(d); });
    return { design: first, pieces };
  }

  /** Second look: compare the photo with the parts the workshop already has and list what is still missing. */
  async function recheck(imageB64, mime, pieces, lang) {
    const am = lang === 'am' || lang === 'ti';
    const have = (Array.isArray(pieces) ? pieces : []).slice(0, 8).map((p, i) => ({ index: i, type: String(p.category || ''), size_mm: [p.W, p.H, p.D], doors: p.doors, drawers: p.drawers,
      components: (Array.isArray(p.components) ? p.components : []).slice(0, 60).map(c => `${c.qty || 1} × ${String(c.name || c.kind).slice(0, 60)} (${c.kind})`) }));
    const prompt = `A furniture workshop listed these pieces and parts from the photo: ${JSON.stringify(have)}.
Look at the photo very carefully and find what is still MISSING: decorations, carvings, pilasters, mouldings, padded / upholstered parts and the frame behind them, buttons, legs, handles, glass, mirrors, drawers, doors, or whole pieces (for example a bedside table).
Do not repeat parts that are already listed. If nothing is missing return an empty list.
Return ONLY one JSON object: {"missing": [ {"piece": index of the piece it belongs to (or -1 for a whole new piece), "component": component object, "new_piece": piece object when piece is -1, "reason": short reason} ]}
${COMP_SPEC}
A new piece uses: ${PIECE_SPEC(G.CATEGORIES.map(c => `"${c[0]}"`).join(', '))}
${am ? 'Write "name", "notes" and "reason" in Amharic only.' : 'Write in English.'}`;
    const text = await generate([{ text: prompt }, { inline_data: { mime_type: mime || 'image/jpeg', data: imageB64 } }], 0.2, true);
    let raw;
    try { raw = extractJson(text); } catch (e) { throw Object.assign(new Error('AI answer could not be read'), { code: 'ai_bad_answer' }); }
    const n = have.length;
    return { missing: (Array.isArray(raw.missing) ? raw.missing : []).slice(0, 40).map(m => {
      const piece = Number.isInteger(m.piece) && m.piece >= 0 && m.piece < n ? m.piece : -1;
      if (piece < 0) return m.new_piece ? { piece: -1, newPiece: normPiece(m.new_piece, null), reason: String(m.reason || '').slice(0, 200) } : null;
      return m.component ? { piece, component: normComp(m.component), reason: String(m.reason || '').slice(0, 200) } : null;
    }).filter(Boolean) };
  }

  /** Room photo: where should each piece stand? Boxes are [ymin, xmin, ymax, xmax] on a 0–1000 scale of the photo. */
  async function roomPlace(imageB64, mime, items, wallMm, lang) {
    const am = lang === 'am' || lang === 'ti';
    const list = (Array.isArray(items) ? items : []).slice(0, 8).map((x, i) => ({ index: i, name: String(x.name || '').slice(0, 60), type: String(x.category || ''), width_mm: Number(x.W) || 0, height_mm: Number(x.H) || 0, depth_mm: Number(x.D) || 0 }));
    const prompt = `This is a photo of a room in a customer's home. A furniture workshop wants to show where these pieces would stand: ${JSON.stringify(list)}.
Find the floor, walls, doors, windows and sockets. Choose a sensible place for each piece (against a wall, not blocking doors or windows, kitchen cabinets along the wall at floor level, wall cabinets above them, a bed with its headboard against a wall).
Use the real sizes${Number(wallMm) > 0 ? ` and the fact that the main visible wall is ${Number(wallMm)} mm wide` : ' and typical room proportions (doors are about 2100 mm high and 900 mm wide)'} so each box has the right size in the photo.
Return ONLY one JSON object: {"placements": [ {"index": item index, "box_2d": [ymin, xmin, ymax, xmax] on a 0-1000 scale of the photo for the front face of the piece, "side": "front" | "left" | "right" (which side of the piece faces the camera), "note": short note} ], "advice": one or two short sentences about the layout, "wall_mm": your estimate of the main wall width in mm}
${am ? 'Write "note" and "advice" in Amharic only.' : 'Write "note" and "advice" in English.'}`;
    const text = await generate([{ text: prompt }, { inline_data: { mime_type: mime || 'image/jpeg', data: imageB64 } }], 0.2, true);
    let raw;
    try { raw = extractJson(text); } catch (e) { throw Object.assign(new Error('AI answer could not be read'), { code: 'ai_bad_answer' }); }
    const n = list.length;
    const placements = (Array.isArray(raw.placements) ? raw.placements : []).map(p => {
      const b = Array.isArray(p.box_2d) ? p.box_2d.map(Number) : null;
      if (!(Number.isInteger(p.index) && p.index >= 0 && p.index < n) || !b || b.length !== 4 || b.some(v => !Number.isFinite(v))) return null;
      const y0 = clamp(Math.min(b[0], b[2]), 0, 1000, 0) / 1000, y1 = clamp(Math.max(b[0], b[2]), 0, 1000, 1000) / 1000, x0 = clamp(Math.min(b[1], b[3]), 0, 1000, 0) / 1000, x1 = clamp(Math.max(b[1], b[3]), 0, 1000, 1000) / 1000;
      if (x1 - x0 < 0.02 || y1 - y0 < 0.02) return null;
      return { index: p.index, x: x0, y: y0, w: x1 - x0, h: y1 - y0, side: ['front', 'left', 'right'].includes(p.side) ? p.side : 'front', note: String(p.note || '').slice(0, 200) };
    }).filter(Boolean);
    return { placements, advice: String(raw.advice || '').slice(0, 400), wallMm: Math.round(clamp(raw.wall_mm, 0, 50000, 0)) };
  }

  return { enabled, model, chat, photoToDesign, recheck, roomPlace, generate };
}

module.exports = { createAI, normaliseDesign, extractJson };
