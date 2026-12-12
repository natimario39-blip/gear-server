/* GEAR FURNITURE STUDIO — calculation engine (no dependencies)
 * Works in browser (window.GFS) and Node (module.exports).
 * Units: millimetres, ETB. Coordinates: X = width, Y = height, Z = depth (front face at z = D).
 */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Default configurable rules                                          */
  /* ------------------------------------------------------------------ */
  const DEFAULT_RULES = {
    doorGap: 3,              // gap between overlay doors / fronts (mm)
    edgeGap: 1.5,            // gap at outer edges of overlay fronts
    slideGap: 12.5,          // per side clearance for side-mount drawer slides
    slideLengths: [250, 300, 350, 400, 450, 500, 550, 600],
    drawerFrontH: 180,
    drawerBoxDrop: 40,       // drawer box height = front height - drop
    drawerBottomT: 6,
    backT: 6,
    backInset: 0,
    hingeTable: [[900, 2], [1600, 3], [2000, 4], [2400, 5]], // door height <= h : n hinges
    hingeEdgeOffset: 100,
    minHingeDoorT: 16,
    maxDoorWidth: 600,
    shelfSupportsPerShelf: 4,
    screwsPerJoint: 4,
    screwsPerHinge: 4,
    screwsPerSlidePair: 12,
    screwsPerHandle: 2,
    edgeWastePct: 10,
    deductEdge: true,        // subtract banding thickness from cut sizes so finished sizes are exact
    edgeTFront: 2,           // banding thickness on doors and drawer fronts (mm)
    edgeTBody: 1,            // banding thickness on carcass and other parts (mm)
    splitBack: true,         // split a back panel that is larger than its sheet into strips that fit
    maxShelfSpan: { MDF: 800, PB: 700, PLY: 900, MEL: 750, SW: 1000, HDF: 400 },
    minCarcassT: 15,
    minRemnant: { L: 300, W: 100 },
    innerDrawerClear: 20,    // extra side clearance for drawers behind a door (hinge plates)
    railDrop: 60,            // wardrobe rail centre below the top panel
    // production time (minutes)
    tCutPerPart: 3, tEdgePerM: 1.2, tDrillPerHw: 2, tAssemblyPerPart: 4, tFinishPerM2: 20, tSetup: 30
  };

  const MATERIAL_CODES = { MDF: 'MDF', PB: 'Particle board', PLY: 'Plywood', MEL: 'Melamine board', SW: 'Solid wood', HDF: 'HDF / hardboard', LAM: 'Laminated board' };

  /* ------------------------------------------------------------------ */
  /* Design generators: produce editable 3D boxes (= panels)             */
  /* ------------------------------------------------------------------ */
  let _id = 0;
  const nid = () => 'p' + (++_id).toString(36) + Math.random().toString(36).slice(2, 6);

  function box(name, role, x, y, z, w, h, d, extra) {
    return Object.assign({ id: nid(), name, role, x: r1(x), y: r1(y), z: r1(z), w: r1(w), h: r1(h), d: r1(d) }, extra || {});
  }
  function r1(v) { return Math.round(v * 10) / 10; }

  const CATEGORIES = [
    // key, generator, defaults
    ['kitchen_base', 'carcass', { W: 600, H: 870, D: 560, t: 18, plinth: 100, shelves: 1, partitions: 0, doors: 1, drawers: 1, top: 'none' }],
    ['kitchen_wall', 'carcass', { W: 800, H: 720, D: 320, t: 18, plinth: 0, shelves: 2, partitions: 0, doors: 2, drawers: 0 }],
    ['kitchen_cabinet', 'carcass', { W: 1200, H: 870, D: 560, t: 18, plinth: 100, shelves: 1, partitions: 1, doors: 2, drawers: 3 }],
    ['wardrobe', 'carcass', { W: 1200, H: 2100, D: 580, t: 18, plinth: 80, shelves: 4, partitions: 1, doors: 2, drawers: 2 }],
    ['wardrobe_sliding', 'carcass', { W: 1800, H: 2200, D: 620, t: 18, plinth: 80, shelves: 4, partitions: 2, doors: 2, drawers: 0, sliding: true }],
    ['tv_stand', 'carcass', { W: 1600, H: 500, D: 400, t: 18, plinth: 60, shelves: 0, partitions: 2, doors: 2, drawers: 1 }],
    ['shoe_cabinet', 'carcass', { W: 900, H: 1100, D: 350, t: 16, plinth: 60, shelves: 4, partitions: 0, doors: 2, drawers: 0 }],
    ['bookshelf', 'carcass', { W: 900, H: 1800, D: 300, t: 18, plinth: 60, shelves: 4, partitions: 0, doors: 0, drawers: 0 }],
    ['office_cabinet', 'carcass', { W: 900, H: 1900, D: 420, t: 18, plinth: 60, shelves: 4, partitions: 0, doors: 2, drawers: 0 }],
    ['bathroom_cabinet', 'carcass', { W: 600, H: 700, D: 180, t: 16, plinth: 0, shelves: 2, partitions: 0, doors: 1, drawers: 0 }],
    ['display_cabinet', 'carcass', { W: 1000, H: 1900, D: 400, t: 18, plinth: 80, shelves: 4, partitions: 0, doors: 2, drawers: 0, glassDoors: true }],
    ['bedroom_dresser', 'carcass', { W: 1000, H: 850, D: 450, t: 18, plinth: 60, shelves: 0, partitions: 0, doors: 0, drawers: 4 }],
    ['shop_counter', 'carcass', { W: 1500, H: 950, D: 550, t: 18, plinth: 80, shelves: 1, partitions: 1, doors: 0, drawers: 2 }],
    ['reception_desk', 'desk', { W: 1800, H: 1050, D: 700, t: 18, modesty: true, deskH: 750 }],
    ['office_desk', 'desk', { W: 1400, H: 750, D: 700, t: 25, modesty: true }],
    ['dining_table', 'table', { W: 1600, H: 760, D: 900, t: 30, leg: 70, apron: 90 }],
    ['dining_chair', 'chair', { W: 450, H: 900, D: 480, t: 20, leg: 40, seatH: 450 }],
    ['bed_frame', 'bed', { W: 1600, H: 1000, D: 2000, t: 25, railH: 250, slats: 14 }],
    ['interior_door', 'door', { W: 900, H: 2100, D: 40, t: 40, stile: 120, rails: 3, panelT: 12 }],
    ['panel_door', 'door', { W: 800, H: 2050, D: 40, t: 40, stile: 110, rails: 4, panelT: 12 }],
    ['door_frame', 'frame', { W: 900, H: 2100, D: 120, t: 40, profile: 60 }],
    ['window_frame', 'window', { W: 1200, H: 1200, D: 100, t: 40, profile: 60, sashes: 2 }],
    ['shaped_table', 'shapedTable', { W: 1200, H: 750, D: 600, t: 36, leg: 50 }],
    ['free_panel', 'panel', { W: 1200, H: 18, D: 600, t: 18 }],
    ['custom', 'carcass', { W: 800, H: 800, D: 400, t: 18, plinth: 0, shelves: 1, partitions: 0, doors: 0, drawers: 0 }]
  ];

  function categoryDefaults(key) {
    const c = CATEGORIES.find(c => c[0] === key) || CATEGORIES[CATEGORIES.length - 1];
    return { category: c[0], generator: c[1], params: Object.assign({}, c[2]) };
  }

  function generate(category, params, rules) {
    rules = Object.assign({}, DEFAULT_RULES, rules || {});
    const def = categoryDefaults(category);
    const p = Object.assign({}, def.params, params || {});
    const g = GENERATORS[def.generator];
    const boxes = g(p, rules);
    return boxes;
  }

  /* ---------------- bay layout (interactive designer) ---------------- */
  function defaultLayout(p) {
    const n = Math.max(1, (p.partitions | 0) + 1), nd = Math.max(0, p.doors | 0), bays = [];
    for (let i = 0; i < n; i++) bays.push({ w: 0, shelves: Math.max(0, p.shelves | 0), shelfD: 0, shelfAlign: 'back', shelfYs: null, drawers: i === 0 ? Math.max(0, p.drawers | 0) : 0, drawerH: 0, drawerInner: false, rod: false,
      door: { type: nd > 0 ? 'full' : 'none', style: p.doorStyle === 'inset' ? 'inner' : 'outer', side: 'auto', glass: !!p.glassDoors } });
    return { bays };
  }
  /** Bay geometry shared by the generator and the editor. */
  function layoutGeometry(p, R) {
    R = Object.assign({}, DEFAULT_RULES, R || {});
    const { W, H, t } = p, pl = +p.plinth || 0, L = p.layout || defaultLayout(p), n = L.bays.length;
    const iy0 = pl + t, iy1 = H - t, IW = W - 2 * t, avail = IW - (n - 1) * t;
    const fixed = L.bays.reduce((s, b) => s + (b.w > 0 ? b.w : 0), 0), nAuto = L.bays.filter(b => !(b.w > 0)).length;
    let autoW = nAuto ? (avail - fixed) / nAuto : 0;
    const ws = L.bays.map(b => b.w > 0 ? b.w : autoW);
    if (!nAuto) { const k = avail / fixed; ws.forEach((w, i) => ws[i] = w * k); }
    let x = t; const bays = [];
    L.bays.forEach((b, i) => {
      const fH = b.drawerH > 0 ? b.drawerH : R.drawerFrontH, nd = Math.max(0, b.drawers | 0);
      const dz = nd * fH, zoneB = nd ? Math.min(iy1 - 50, iy0 + dz) + t : iy0;   // above drawers (+ separator)
      bays.push({ i, x, w: ws[i], iy0, iy1, drawerTop: nd ? Math.min(iy1 - 50, iy0 + dz) : iy0, zoneB: nd ? zoneB : iy0, fH, nd });
      x += ws[i] + t;
    });
    return { bays, iy0, iy1, pl, layout: L };
  }
  function shelfYs(b, g, t) {
    const n = Math.max(0, b.shelves | 0), lo = g.zoneB, hi = g.iy1 - (b.rod ? 90 : 0);
    if (b.shelfYs && b.shelfYs.length === n) return b.shelfYs.map(y => Math.max(lo, Math.min(g.iy1 - t, y)));
    return Array.from({ length: n }, (_, k) => r1(lo + (hi - lo) / (n + 1) * (k + 1) - t / 2));
  }
  function carcassLayout(p, R) {
    const { W, H, D, t } = p, bt = R.backT, cd = D - bt, out = [];
    const G2 = layoutGeometry(p, R), { iy0, iy1, pl } = G2, L = G2.layout, n = L.bays.length, legs = p.base === 'legs';
    out.push(box('Left side', 'side', 0, 0, bt, t, H, cd));
    out.push(box('Right side', 'side', W - t, 0, bt, t, H, cd));
    out.push(box('Bottom', 'bottom', t, pl, bt, W - 2 * t, t, cd));
    out.push(box('Top', 'top', t, H - t, bt, W - 2 * t, t, cd));
    out.push(box('Back', 'back', 0, pl, 0, W, H - pl, bt, { mat: 'back' }));
    if (pl > 0 && !legs) out.push(box('Plinth / kick board', 'plinth', t, 0, D - 60 - t, W - 2 * t, pl, t));
    G2.bays.forEach((g, i) => {
      const b = L.bays[i], bx = g.x, bw = g.w;
      if (i < n - 1) out.push(box('Partition ' + (i + 1), 'partition', bx + bw, iy0, bt, t, iy1 - iy0, cd - 2, { bay: i }));
      const left = i === 0, right = i === n - 1;
      const ox0 = left ? R.edgeGap : bx - t / 2 + R.doorGap / 2, ox1 = right ? W - R.edgeGap : bx + bw + t / 2 - R.doorGap / 2;  // overlay span
      const hasDoor = b.door && b.door.type !== 'none';
      // drawers
      if (g.nd) {
        const inner = !!b.drawerInner, clr = inner ? R.innerDrawerClear : 0, frontInset = inner ? (hasDoor && b.door.style !== 'inner' ? 25 : t + 25) : 0;
        const slideLen = pickSlide(cd - 20 - frontInset - (inner ? 0 : 0), R.slideLengths), boxH = g.fH - R.drawerBoxDrop, bwd = bw - 2 * (R.slideGap + clr);
        if (g.drawerTop < iy1 - 60) out.push(box('Drawer zone shelf', 'shelf', bx, g.drawerTop, bt, bw, t, cd - 20, { fixed: true, bay: i }));
        const dg = b.drawerGap > 0 ? b.drawerGap : R.doorGap;   // gap between drawer fronts
        for (let k = 0; k < g.nd; k++) {
          const y = iy0 + k * g.fH; let fx, fw, fy, fh, fz;
          if (inner) { fx = bx + clr + 2; fw = bw - 2 * clr - 4; fy = y + dg / 2 + 10; fh = g.fH - dg - 20; fz = D - frontInset - t; }
          else { fx = ox0; fw = ox1 - ox0; fy = k === 0 ? (pl ? pl + R.edgeGap : R.edgeGap) : y + dg / 2; fh = (k === 0 ? y + g.fH - fy : g.fH) - dg / 2; fz = D; }
          out.push(box('Drawer front ' + (i + 1) + '.' + (k + 1), 'drawerFront', fx, fy, fz, fw, fh, t, { drawer: i * 10 + k, bay: i, inner }));
          const dz = fz - slideLen, dy = y + 15, sx = bx + R.slideGap + clr;
          out.push(box('Drawer side L' + (i + 1) + '.' + (k + 1), 'drawerSide', sx, dy, dz, t, boxH, slideLen, { drawer: i * 10 + k, slide: slideLen, bay: i }));
          out.push(box('Drawer side R' + (i + 1) + '.' + (k + 1), 'drawerSide', sx + bwd - t, dy, dz, t, boxH, slideLen, { drawer: i * 10 + k, bay: i }));
          out.push(box('Drawer back ' + (i + 1) + '.' + (k + 1), 'drawerBack', sx + t, dy + R.drawerBottomT, dz, bwd - 2 * t, boxH - R.drawerBottomT, t, { drawer: i * 10 + k, bay: i }));
          out.push(box('Drawer inner front ' + (i + 1) + '.' + (k + 1), 'drawerBack', sx + t, dy + R.drawerBottomT, fz - t, bwd - 2 * t, boxH - R.drawerBottomT, t, { drawer: i * 10 + k, bay: i }));
          out.push(box('Drawer bottom ' + (i + 1) + '.' + (k + 1), 'drawerBottom', sx, dy, dz, bwd, R.drawerBottomT, slideLen, { drawer: i * 10 + k, mat: 'back', bay: i }));
        }
      }
      // shelves
      const sd = b.shelfD > 0 ? Math.min(b.shelfD, cd - 20) : cd - 20;
      const sz = b.shelfAlign === 'front' ? bt + (cd - 20) - sd + 20 - 20 : bt + 2;
      shelfYs(b, g, t).forEach((y, k) => { const fx = (b.fixedShelves || []).includes(k);
        out.push(box((fx ? 'Fixed shelf ' : 'Shelf ') + (i + 1) + '.' + (k + 1), 'shelf', fx ? bx : bx + 1, y, fx ? bt : sz, fx ? bw : bw - 2, t, fx ? cd - 2 : sd, { bay: i, shelf: k, structural: fx })); });
      if (b.rod) out.push(box('Wardrobe rail ' + (i + 1), 'rod', bx + 2, iy1 - R.railDrop - 12, bt + cd / 2 - 12, bw - 4, 25, 25, { bay: i, mat: 'hw' }));
      // doors
      if (hasDoor) {
        const d = b.door, inner = d.style === 'inner';
        const shelves = shelfYs(b, g, t), mid = (g.zoneB + iy1) / 2;
        const split = shelves.length ? shelves.reduce((a, c) => Math.abs(c + t / 2 - mid) < Math.abs(a + t / 2 - mid) ? c : a) + t / 2 : mid;
        const outerDrawers = g.nd && !b.drawerInner;
        let lo = inner ? (outerDrawers ? g.drawerTop + t : iy0) + R.doorGap / 2 : (outerDrawers ? g.drawerTop + R.doorGap / 2 : (pl ? pl + R.edgeGap : R.edgeGap));
        let hi = inner ? iy1 - R.doorGap / 2 : H - R.edgeGap;
        const x0 = inner ? bx + R.doorGap / 2 : ox0, x1 = inner ? bx + bw - R.doorGap / 2 : ox1, z = inner ? D - t : D;
        const ranges = d.type === 'top' ? [[split + R.doorGap / 2, hi]] : d.type === 'bottom' ? [[lo, split - R.doorGap / 2]] : d.type === 'split' ? [[lo, split - R.doorGap / 2], [split + R.doorGap / 2, hi]] : [[lo, hi]];
        const two = (x1 - x0) > R.maxDoorWidth;
        ranges.forEach(([ya, yb], r) => {
          if (yb - ya < 60) return;
          if (two) {
            const dw = (x1 - x0 - R.doorGap) / 2;
            out.push(box(`Door ${i + 1}.${r + 1}L`, 'door', x0, ya, z, dw, yb - ya, t, { bay: i, hingeSide: 'L', style: inner ? 'inset' : 'full', glass: !!d.glass }));
            out.push(box(`Door ${i + 1}.${r + 1}R`, 'door', x0 + dw + R.doorGap, ya, z, dw, yb - ya, t, { bay: i, hingeSide: 'R', style: inner ? 'inset' : 'full', glass: !!d.glass }));
          } else {
            const side = d.side === 'L' || d.side === 'R' ? d.side : (i < n / 2 ? 'L' : 'R');
            out.push(box(`Door ${i + 1}.${r + 1}`, 'door', x0, ya, z, x1 - x0, yb - ya, t, { bay: i, hingeSide: side, style: inner ? 'inset' : 'full', glass: !!d.glass }));
          }
        });
      }
    });
    return out;
  }

  const GENERATORS = {
    carcass(p, R) {
      if (p.layout) return carcassLayout(p, R);
      const { W, H, D, t } = p;
      const pl = +p.plinth || 0, bt = R.backT;
      const style = p.doorStyle || 'full', inset = style === 'inset' && !p.sliding;  // full overlay | half overlay | inset
      const out = [];
      const cd = D - bt;                       // carcass depth in front of back panel
      out.push(box('Left side', 'side', 0, 0, bt, t, H, cd));
      out.push(box('Right side', 'side', W - t, 0, bt, t, H, cd));
      out.push(box('Bottom', 'bottom', t, pl, bt, W - 2 * t, t, cd));
      out.push(box('Top', 'top', t, H - t, bt, W - 2 * t, t, cd));
      out.push(box('Back', 'back', 0, pl, 0, W, H - pl, bt, { mat: 'back' }));
      if (pl > 0) out.push(box('Plinth / kick board', 'plinth', t, 0, D - 60 - t, W - 2 * t, pl, t));
      const iy0 = pl + t, iy1 = H - t, IW = W - 2 * t, IH = iy1 - iy0;
      const nPart = Math.max(0, p.partitions | 0);
      const bayW = (IW - nPart * t) / (nPart + 1);
      for (let i = 1; i <= nPart; i++) {
        const x = t + i * bayW + (i - 1) * t;
        out.push(box('Partition ' + i, 'partition', x, iy0, bt, t, IH, cd - 2));
      }
      // drawers in bay 0 (bottom zone)
      const nDr = Math.max(0, p.drawers | 0);
      const fH = R.drawerFrontH;
      const drawerZone = nDr * fH;
      const bayX = i => t + i * (bayW + t);
      if (nDr > 0) {
        const bx = bayX(0);
        // drawer separator above drawers
        if (drawerZone < IH - 50) out.push(box('Drawer zone shelf', 'shelf', bx, iy0 + drawerZone, bt, bayW, t, cd - 20, { fixed: true }));
        const slideLen = pickSlide(cd - 20 - (inset ? t : 0), R.slideLengths);
        const boxH = fH - R.drawerBoxDrop, bw = bayW - 2 * R.slideGap;
        for (let k = 0; k < nDr; k++) {
          const y = iy0 + k * fH;
          let fy = (k === 0 ? (pl ? pl + R.edgeGap : R.edgeGap) : y + R.doorGap / 2);
          let fx = nPart === 0 ? R.edgeGap : bx - t / 2 + R.doorGap / 2;
          let fw = nPart === 0 ? W - 2 * R.edgeGap : bayW + t - R.doorGap;
          let fh = (k === 0 ? y + fH - fy : fH) - R.doorGap / 2, fz = D;
          if (inset) { fx = bx + R.doorGap / 2; fw = bayW - R.doorGap; fy = y + R.doorGap / 2; fh = fH - R.doorGap; fz = D - t; }
          out.push(box('Drawer front ' + (k + 1), 'drawerFront', fx, fy, fz, fw, fh, t, { drawer: k }));
          const dz = D - (inset ? t : 0) - slideLen, dy = y + 15;
          out.push(box('Drawer side L' + (k + 1), 'drawerSide', bx + R.slideGap, dy, dz, t, boxH, slideLen, { drawer: k, slide: slideLen }));
          out.push(box('Drawer side R' + (k + 1), 'drawerSide', bx + bayW - R.slideGap - t, dy, dz, t, boxH, slideLen, { drawer: k }));
          out.push(box('Drawer back ' + (k + 1), 'drawerBack', bx + R.slideGap + t, dy + R.drawerBottomT, dz, bw - 2 * t, boxH - R.drawerBottomT, t, { drawer: k }));
          out.push(box('Drawer inner front ' + (k + 1), 'drawerBack', bx + R.slideGap + t, dy + R.drawerBottomT, D - (inset ? 2 * t : t), bw - 2 * t, boxH - R.drawerBottomT, t, { drawer: k }));
          out.push(box('Drawer bottom ' + (k + 1), 'drawerBottom', bx + R.slideGap, dy, dz, bw, R.drawerBottomT, slideLen, { drawer: k, mat: 'back' }));
        }
      }
      // shelves per bay
      const nSh = Math.max(0, p.shelves | 0);
      for (let b = 0; b <= nPart; b++) {
        const bot = (b === 0 && nDr > 0) ? iy0 + drawerZone + t : iy0;
        const span = iy1 - bot;
        if (span <= 0) continue;
        for (let s = 1; s <= nSh; s++) {
          const y = bot + (span / (nSh + 1)) * s - t / 2;
          out.push(box('Shelf ' + (b + 1) + '.' + s, 'shelf', bayX(b) + 1, y, bt + 20, bayW - 2, t, cd - 40));
        }
      }
      // doors (cover area above drawers, or entire front)
      const nDo = Math.max(0, p.doors | 0);
      if (nDo > 0) {
        const doorBottom = (nDr > 0 && nPart === 0) ? iy0 + drawerZone : pl;
        const y0 = doorBottom + (doorBottom === pl ? R.edgeGap : R.doorGap / 2);
        const dh = H - R.edgeGap - y0;
        if (p.sliding) {
          const ov = 40, dw = (W + ov) / 2;
          out.push(box('Sliding door 1', 'door', 0, y0, D, dw, dh, t, { sliding: true }));
          out.push(box('Sliding door 2', 'door', W - dw, y0, D + t + 5, dw, dh, t, { sliding: true }));
        } else {
          let x0 = R.edgeGap, x1 = W - R.edgeGap, yy0 = y0, ddh = dh, dz = D;
          if (style === 'half') { x0 = t / 2 + R.doorGap / 2; x1 = W - t / 2 - R.doorGap / 2; }
          if (inset) { x0 = t + R.doorGap / 2; x1 = W - t - R.doorGap / 2; yy0 = (doorBottom === pl ? iy0 : doorBottom + t) + R.doorGap / 2; ddh = iy1 - R.doorGap / 2 - yy0; dz = D - t; }
          if (nDr > 0 && nPart > 0) x0 = inset ? bayX(1) + R.doorGap / 2 : bayX(1) - t / 2 + R.doorGap / 2; // doors over remaining bays
          const dw = (x1 - x0 - (nDo - 1) * R.doorGap) / nDo;
          for (let i = 0; i < nDo; i++) {
            out.push(box('Door ' + (i + 1), 'door', x0 + i * (dw + R.doorGap), yy0, dz, dw, ddh, t, { glass: !!p.glassDoors, hingeSide: i % 2 ? 'R' : 'L', style }));
          }
        }
      }
      return out;
    },
    desk(p) {
      const { W, D, t } = p, H = p.deskH || p.H;
      const out = [box('Desk top', 'top', 0, H - t, 0, W, t, D),
        box('Left leg panel', 'side', 0, 0, 0, t, H - t, D),
        box('Right leg panel', 'side', W - t, 0, 0, t, H - t, D)];
      if (p.modesty) out.push(box('Modesty panel', 'back', t, 250, 80, W - 2 * t, H - t - 250, t));
      if (p.H > H + 100) { // reception: raised counter at front
        out.push(box('Counter front', 'back', 0, 0, D, W, p.H, t));
        out.push(box('Counter top', 'top', 0, p.H, D - 200, W, t, 200 + t));
      }
      return out;
    },
    table(p) {
      const { W, H, D, t } = p, L = p.leg, A = p.apron, lh = H - t;
      const out = [box('Table top', 'top', 0, lh, 0, W, t, D, { mat: 'solid' })];
      const inset = 40;
      [[inset, inset], [W - inset - L, inset], [inset, D - inset - L], [W - inset - L, D - inset - L]].forEach((c, i) =>
        out.push(box('Leg ' + (i + 1), 'leg', c[0], 0, c[1], L, lh, L, { mat: 'solid' })));
      out.push(box('Apron front', 'apron', inset + L, lh - A, D - inset - L / 2 - 11, W - 2 * (inset + L), A, 22, { mat: 'solid' }));
      out.push(box('Apron back', 'apron', inset + L, lh - A, inset + L / 2 - 11, W - 2 * (inset + L), A, 22, { mat: 'solid' }));
      out.push(box('Apron left', 'apron', inset + L / 2 - 11, lh - A, inset + L, 22, A, D - 2 * (inset + L), { mat: 'solid' }));
      out.push(box('Apron right', 'apron', W - inset - L / 2 - 11, lh - A, inset + L, 22, A, D - 2 * (inset + L), { mat: 'solid' }));
      return out;
    },
    shapedTable(p) {
      // MDF top (shape editable: default rounded ends) on four square legs
      const { W, H, D, t } = p, L = p.leg || 50, lh = H - t, sh = defaultShape(); sh.outer.endL = sh.outer.endR = D / 2;
      const out = [box('Table top', 'top', 0, lh, 0, W, t, D, { shape: sh })];
      const ix = Math.max(D / 2, 120), iz = 70;
      [[ix, iz], [W - ix - L, iz], [ix, D - iz - L], [W - ix - L, D - iz - L]].forEach((c, i) => out.push(box('Leg ' + (i + 1), 'leg', c[0], 0, c[1], L, lh, L, { mat: 'solid' })));
      return out;
    },
    panel(p) {
      // one free panel lying flat — draw any outline and cut-outs on it
      const { W, D, t } = p;
      return [box('Panel', 'panel', 0, 0, 0, W, t, D, { shape: defaultShape() })];
    },
    chair(p) {
      const { W, H, D, t } = p, L = p.leg, S = p.seatH;
      return [
        box('Seat', 'top', 0, S - t, 0, W, t, D, { mat: 'solid' }),
        box('Front leg L', 'leg', 0, 0, D - L, L, S - t, L, { mat: 'solid' }),
        box('Front leg R', 'leg', W - L, 0, D - L, L, S - t, L, { mat: 'solid' }),
        box('Back leg L', 'leg', 0, 0, 0, L, H, L, { mat: 'solid' }),
        box('Back leg R', 'leg', W - L, 0, 0, L, H, L, { mat: 'solid' }),
        box('Back rail top', 'apron', L, H - 120, 5, W - 2 * L, 100, 25, { mat: 'solid' }),
        box('Back rail mid', 'apron', L, S + 150, 5, W - 2 * L, 60, 25, { mat: 'solid' }),
        box('Seat rail front', 'apron', L, S - t - 70, D - L + 10, W - 2 * L, 70, 20, { mat: 'solid' }),
        box('Seat rail back', 'apron', L, S - t - 70, 10, W - 2 * L, 70, 20, { mat: 'solid' }),
        box('Seat rail L', 'apron', 10, S - t - 70, L, 20, 70, D - 2 * L, { mat: 'solid' }),
        box('Seat rail R', 'apron', W - 30, S - t - 70, L, 20, 70, D - 2 * L, { mat: 'solid' })
      ];
    },
    bed(p) {
      const { W, H, D, t } = p, rh = p.railH, n = Math.max(2, p.slats | 0);
      const out = [
        box('Headboard', 'side', 0, 0, 0, W, H, t),
        box('Footboard', 'side', 0, 0, D - t, W, rh + 150, t),
        box('Side rail L', 'apron', 0, 150, t, t, rh, D - 2 * t),
        box('Side rail R', 'apron', W - t, 150, t, t, rh, D - 2 * t),
        box('Centre rail', 'apron', W / 2 - 15, 150, t, 30, 100, D - 2 * t, { mat: 'solid' })
      ];
      const gap = (D - 2 * t - n * 70) / (n - 1);
      for (let i = 0; i < n; i++) out.push(box('Slat ' + (i + 1), 'slat', t, 150 + 100, t + i * (70 + gap), W - 2 * t, 18, 70, { mat: 'solid' }));
      return out;
    },
    door(p) {
      const { W, H, t } = p, s = p.stile, nR = Math.max(2, p.rails | 0), rw = s, out = [];
      out.push(box('Stile L', 'stile', 0, 0, 0, s, H, t, { mat: 'solid' }));
      out.push(box('Stile R', 'stile', W - s, 0, 0, s, H, t, { mat: 'solid' }));
      const between = (H - nR * rw) / (nR - 1);
      for (let i = 0; i < nR; i++) {
        const y = i * (rw + between);
        out.push(box('Rail ' + (i + 1), 'rail', s, y, 0, W - 2 * s, rw, t, { mat: 'solid' }));
        if (i < nR - 1) out.push(box('Panel ' + (i + 1), 'panel', s - 10, y + rw - 10, (t - p.panelT) / 2, W - 2 * s + 20, between + 20, p.panelT));
      }
      return out;
    },
    frame(p) {
      const { W, H, D } = p, f = p.profile;
      return [
        box('Jamb L', 'stile', 0, 0, 0, f, H, D, { mat: 'solid' }),
        box('Jamb R', 'stile', W - f, 0, 0, f, H, D, { mat: 'solid' }),
        box('Head', 'rail', 0, H, 0, W, f, D, { mat: 'solid' })
      ];
    },
    window(p) {
      const { W, H, D } = p, f = p.profile, n = Math.max(1, p.sashes | 0), out = [
        box('Jamb L', 'stile', 0, 0, 0, f, H, D, { mat: 'solid' }),
        box('Jamb R', 'stile', W - f, 0, 0, f, H, D, { mat: 'solid' }),
        box('Head', 'rail', f, H - f, 0, W - 2 * f, f, D, { mat: 'solid' }),
        box('Sill', 'rail', f, 0, 0, W - 2 * f, f, D + 30, { mat: 'solid' })];
      const sw = (W - 2 * f) / n, sh = H - 2 * f, sp = 50;
      for (let i = 0; i < n; i++) {
        const x = f + i * sw;
        out.push(box('Sash ' + (i + 1) + ' stile L', 'stile', x, f, 20, sp, sh, 45, { mat: 'solid' }));
        out.push(box('Sash ' + (i + 1) + ' stile R', 'stile', x + sw - sp, f, 20, sp, sh, 45, { mat: 'solid' }));
        out.push(box('Sash ' + (i + 1) + ' rail top', 'rail', x + sp, f + sh - sp, 20, sw - 2 * sp, sp, 45, { mat: 'solid' }));
        out.push(box('Sash ' + (i + 1) + ' rail bottom', 'rail', x + sp, f, 20, sw - 2 * sp, sp, 45, { mat: 'solid' }));
      }
      return out;
    }
  };

  function pickSlide(depth, lengths) {
    let best = 0;
    for (const L of lengths) if (L <= depth && L > best) best = L;
    return best || lengths[0];
  }

  /* ------------------------------------------------------------------ */
  /* Panels from boxes, edge banding, hardware, warnings                 */
  /* ------------------------------------------------------------------ */
  const EDGE_RULES = { // which edges get banding: [L-edges, W-edges]
    side: [1, 0], top: [1, 0], bottom: [1, 0], shelf: [1, 0], partition: [1, 0], plinth: [1, 0],
    door: [2, 2], drawerFront: [2, 2], drawerSide: [1, 0], drawerBack: [1, 0], back: [0, 0], drawerBottom: [0, 0],
    panel: [0, 0], leg: [0, 0], apron: [0, 0], slat: [0, 0], stile: [0, 0], rail: [0, 0]
  };

  /** Resolve the material for a box. materials: map id -> {id,type,thickness,color,sheetL,sheetW,price,grain,linear} */
  function resolveMaterial(b, design) {
    if (b.matId) return b.matId;
    if (b.mat === 'back') return design.backMat || design.mainMat;
    if (b.mat === 'solid') return design.solidMat || design.mainMat;
    if (b.role === 'door' || b.role === 'drawerFront') return design.frontMat || design.mainMat;
    return design.mainMat;
  }

  function panels(design, materials, rules) {
    const R = Object.assign({}, DEFAULT_RULES, rules || {});
    const out = [];
    for (const b of design.boxes) {
      if (b.role === 'rod' || b.mat === 'hw') continue;
      const split = splitForSheet(b, materials[resolveMaterial(b, design)], R);
      if (split) { split.forEach(sb => out.push(...panels(Object.assign({}, design, { boxes: [sb] }), materials, Object.assign({}, R, { _noSplit: true })))); continue; }
      const dims = [b.w, b.h, b.d].sort((a, c) => c - a);
      const L = dims[0], Wd = dims[1], T = dims[2];
      const matId = resolveMaterial(b, design);
      const m = materials[matId] || {};
      const er = b.edges || EDGE_RULES[b.role] || [1, 0];
      const et = !R.deductEdge || m.linear ? 0 : (b.role === 'door' || b.role === 'drawerFront') ? R.edgeTFront : R.edgeTBody;
      // an edge band along the length sits on the width side, and vice versa
      const cutL = r1(L - er[1] * et), cutW = r1(Wd - er[0] * et);
      const row = {
        boxId: b.id, name: b.name, role: b.role, L: r1(L), W: r1(Wd), T: r1(T), cutL, cutW, edgeT: et, qty: 1, matId,
        grain: b.grain != null ? !!b.grain : !!m.grain, edgeL: er[0], edgeW: er[1],
        edgeLen: r1(er[0] * L + er[1] * Wd), linear: !!m.linear, glass: !!b.glass
      };
      if (isShaped(b.shape) && !m.linear) {
        // a shaped panel is cut from a rectangular blank L × W, then routed / jig-sawn to shape and banded all round
        const si = shapeInfo(L, Wd, b.shape);
        Object.assign(row, { shape: b.shape, shapeKey: JSON.stringify(b.shape), cutL: r1(L), cutW: r1(Wd), edgeL: 0, edgeW: 0,
          edgeLen: r1((b.shape.band === false ? 0 : si.perim) + (b.shape.bandCuts ? si.holesPerim : 0)), perim: r1(si.perim), holesPerim: r1(si.holesPerim), area: Math.round(si.area), cutsN: si.holes.length, shapeProblems: si.problems });
      }
      out.push(row);
    }
    return out;
  }

  /** A thin back panel larger than its sheet is split into equal strips that each fit (joined on a rail or a partition). */
  function splitForSheet(b, m, R) {
    if (R._noSplit || !R.splitBack || !m || m.linear || b.role !== 'back' || !(m.sheetL > 0 && m.sheetW > 0)) return null;
    const dims = [b.w, b.h, b.d].sort((a, c) => c - a); if (dims[2] > 12) return null;
    const grain = b.grain != null ? !!b.grain : !!m.grain, trim = 20;
    const fits = (L, W) => fitsSheet(Math.max(L, W), Math.min(L, W), m.sheetL - trim, m.sheetW - trim, grain && false) && (!grain || fitsSheet(L, W, m.sheetL - trim, m.sheetW - trim, true) || fitsSheet(W, L, m.sheetL - trim, m.sheetW - trim, true));
    if (fits(b.w, b.h)) return null;
    for (let k = 2; k <= 6; k++) {
      if (fits(b.w / k, b.h)) return Array.from({ length: k }, (_, i) => Object.assign({}, b, { id: b.id + '_' + (i + 1), name: `${b.name} (${i + 1}/${k})`, x: r1(b.x + i * b.w / k), w: r1(b.w / k), splitOf: b.id }));
      if (fits(b.w, b.h / k)) return Array.from({ length: k }, (_, i) => Object.assign({}, b, { id: b.id + '_' + (i + 1), name: `${b.name} (${i + 1}/${k})`, y: r1(b.y + i * b.h / k), h: r1(b.h / k), splitOf: b.id }));
    }
    return null;
  }


  /* ---------------- shaped panels (curves, angles, ovals, cut-outs) ----------------
     A panel may carry b.shape. Coordinates are in the panel's own face: u along its length L (0 = left),
     v along its width W (0 = top edge in the drawing). The finished outline always stays inside L × W. */
  const SHAPE_KINDS = ['rect', 'oval', 'poly', 'tri'];
  const CUT_TYPES = ['circle', 'oval', 'rect', 'poly', 'slot'];
  function defaultShape() { return { outer: { kind: 'rect', corners: [{ k: 'none' }, { k: 'none' }, { k: 'none' }, { k: 'none' }], endL: 0, endR: 0, bowT: 0, bowB: 0, sides: 6, rot: 0, a1: 60, a2: 60 }, cuts: [], bandCuts: false }; }
  const DEG = Math.PI / 180;
  function arc3(A, M, B, n) {
    // circular arc through A, M, B (n segments); returns the points after A up to and including B
    const ax = A[0], ay = A[1], bx = M[0], by = M[1], cx = B[0], cy = B[1];
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-9) return [B];
    const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
    const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
    const r = Math.hypot(ax - ux, ay - uy);
    let a0 = Math.atan2(ay - uy, ax - ux), am = Math.atan2(by - uy, bx - ux), a1 = Math.atan2(cy - uy, cx - ux);
    const norm = x => { while (x < 0) x += 2 * Math.PI; while (x >= 2 * Math.PI) x -= 2 * Math.PI; return x; };
    let sweep = norm(a1 - a0); if (norm(am - a0) > sweep) sweep = sweep - 2 * Math.PI;   // go the way that passes M
    const out = []; for (let i = 1; i <= n; i++) { const a = a0 + sweep * i / n; out.push([ux + r * Math.cos(a), uy + r * Math.sin(a)]); }
    out[out.length - 1] = [cx, cy]; return out;
  }
  function regularPoly(n, rot) { n = Math.max(3, Math.min(24, n | 0)); return Array.from({ length: n }, (_, i) => { const a = (rot || 0) * DEG + 2 * Math.PI * i / n - Math.PI / 2; return [Math.cos(a), Math.sin(a)]; }); }
  function fitBox(pts, x0, y0, w, h) {
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), mx = Math.min(...xs), Mx = Math.max(...xs), my = Math.min(...ys), My = Math.max(...ys);
    return pts.map(p => [x0 + (p[0] - mx) / (Mx - mx || 1) * w, y0 + (p[1] - my) / (My - my || 1) * h]);
  }
  function ellipsePts(cx, cy, rx, ry, n) { return Array.from({ length: n }, (_, i) => [cx + rx * Math.cos(2 * Math.PI * i / n), cy + ry * Math.sin(2 * Math.PI * i / n)]); }
  /** Triangle from its base (L) and the two base angles in degrees. */
  function triangleHeight(L, a1, a2) { const t1 = Math.tan(a1 * DEG), t2 = Math.tan(a2 * DEG); return L * t1 * t2 / (t1 + t2); }
  function shapeOutline(L, W, s) {
    const o = Object.assign(defaultShape().outer, (s && s.outer) || {});
    if (o.kind === 'oval') return ellipsePts(L / 2, W / 2, L / 2, W / 2, 96);
    if (o.kind === 'poly') return fitBox(regularPoly(o.sides, o.rot), 0, 0, L, W);
    if (o.kind === 'tri') {
      const a1 = Math.min(89, Math.max(1, +o.a1 || 60)), a2 = Math.min(89, Math.max(1, +o.a2 || 60)), h = triangleHeight(L, a1, a2);
      const apexU = h / Math.tan(a1 * DEG);
      return [[0, W], [L, W], [apexU, W - h]];
    }
    // rect with corner treatments, arc ends and bowed long edges
    const bt = Math.max(0, Math.min(+o.bowT || 0, W / 2)), bb = Math.max(0, Math.min(+o.bowB || 0, W / 2));
    const chordSag = (r, c) => { r = Math.max(r, c / 2); return r - Math.sqrt(Math.max(0, r * r - c * c / 4)); };
    const vT = bt, vB = W - bb;                                   // where the bowed edges meet the ends
    const sagL = o.endL > 0 ? chordSag(+o.endL, vB - vT) : 0, sagR = o.endR > 0 ? chordSag(+o.endR, vB - vT) : 0;
    const C = [[sagL, vT], [L - sagR, vT], [L - sagR, vB], [sagL, vB]];   // TL TR BR BL
    const din = [[0, -1], [1, 0], [0, 1], [-1, 0]], dout = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const free = [!(sagL || bt), !(sagR || bt), !(sagR || bb), !(sagL || bb)];
    const corners = (o.corners || []).concat([{}, {}, {}, {}]).slice(0, 4);
    const pts = [];
    const corner = i => {
      const c = corners[i] || {}, P = C[i];
      if (!free[i] || !c.k || c.k === 'none') { pts.push(P); return; }
      const hIn = din[i][0] !== 0;   // incoming edge horizontal?
      if (c.k === 'round') {
        const r = Math.max(0, Math.min(+c.r || 0, (vB - vT) / 2, L / 2)); if (!r) { pts.push(P); return; }
        const S0 = [P[0] - din[i][0] * r, P[1] - din[i][1] * r], E0 = [P[0] + dout[i][0] * r, P[1] + dout[i][1] * r];
        const cc = [P[0] - din[i][0] * r + dout[i][0] * r, P[1] - din[i][1] * r + dout[i][1] * r];
        const mid = [cc[0] + (P[0] - cc[0]) * Math.SQRT1_2, cc[1] + (P[1] - cc[1]) * Math.SQRT1_2];
        pts.push(S0, ...arc3(S0, mid, E0, 10)); return;
      }
      if (c.k === 'chamfer') {
        const len = Math.max(0, +c.c || 0), a = Math.min(85, Math.max(5, +c.a || 45)), leg = len * Math.tan(a * DEG);
        const lin = hIn ? len : leg, lout = hIn ? leg : len;   // c is measured along the long (horizontal) edge, a against it
        pts.push([P[0] - din[i][0] * lin, P[1] - din[i][1] * lin], [P[0] + dout[i][0] * lout, P[1] + dout[i][1] * lout]); return;
      }
      pts.push(P);
    };
    corner(0);
    if (bt) pts.push(...arc3(C[0], [L / 2, 0], C[1], 32).slice(0, -1));
    corner(1);
    if (sagR) pts.push(...arc3(C[1], [L, (vT + vB) / 2], C[2], 40).slice(0, -1));
    corner(2);
    if (bb) pts.push(...arc3(C[2], [L / 2, W], C[3], 32).slice(0, -1));
    corner(3);
    if (sagL) pts.push(...arc3(C[3], [0, (vT + vB) / 2], C[0], 40).slice(0, -1));
    // drop duplicate neighbours
    return pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.01; });
  }
  function cutPolygon(c) {
    const rot = (+c.rot || 0) * DEG, cs = Math.cos(rot), sn = Math.sin(rot);
    const R = pts => pts.map(([x, y]) => [c.cx + x * cs - y * sn, c.cy + x * sn + y * cs]);
    if (c.type === 'circle') return R(ellipsePts(0, 0, c.d / 2, c.d / 2, 48));
    if (c.type === 'oval') return R(ellipsePts(0, 0, c.w / 2, c.h / 2, 64));
    if (c.type === 'poly') { const n = Math.max(3, c.n | 0), rr = (+c.s || 50) / (2 * Math.sin(Math.PI / n)); return R(regularPoly(n, 0).map(p => [p[0] * rr, p[1] * rr])); }
    if (c.type === 'slot') { const w = Math.max(c.w, c.h), h = Math.min(c.w, c.h), r = h / 2, a = w / 2 - r, pts = []; for (let i = 0; i <= 16; i++) { const t = -Math.PI / 2 + Math.PI * i / 16; pts.push([a + r * Math.cos(t), r * Math.sin(t)]); } for (let i = 0; i <= 16; i++) { const t = Math.PI / 2 + Math.PI * i / 16; pts.push([-a + r * Math.cos(t), r * Math.sin(t)]); } return R(c.w >= c.h ? pts : pts.map(([x, y]) => [y, x])); }
    // rect with optional corner radius
    const w = c.w / 2, h = c.h / 2, r = Math.max(0, Math.min(+c.r || 0, w, h));
    if (!r) return R([[-w, -h], [w, -h], [w, h], [-w, h]]);
    const pts = []; [[w - r, -h + r, -Math.PI / 2], [w - r, h - r, 0], [-w + r, h - r, Math.PI / 2], [-w + r, -h + r, Math.PI]].forEach(([x, y, a0]) => { for (let i = 0; i <= 6; i++) { const a = a0 + Math.PI / 2 * i / 6; pts.push([x + r * Math.cos(a), y + r * Math.sin(a)]); } });
    return R(pts);
  }
  const polyArea = P => P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
  const polyPerim = P => P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0);
  function inPoly(x, y, P) { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if (((P[i][1] > y) !== (P[j][1] > y)) && (x < (P[j][0] - P[i][0]) * (y - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0])) c = !c; return c; }
  function segDist(p, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy; let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); }
  function polyGap(A, B) { let m = Infinity; for (const p of A) for (let i = 0; i < B.length; i++) m = Math.min(m, segDist(p, B[i], B[(i + 1) % B.length])); for (const p of B) for (let i = 0; i < A.length; i++) m = Math.min(m, segDist(p, A[i], A[(i + 1) % A.length])); return m; }
  /** Full geometry + checks for a shaped panel. margin = smallest solid material left between edges (mm). */
  function shapeInfo(L, W, s, margin) {
    margin = margin == null ? 10 : margin;
    const outer = shapeOutline(L, W, s), cuts = ((s && s.cuts) || []).filter(c => CUT_TYPES.includes(c.type)), holes = cuts.map(cutPolygon);
    const problems = [];
    holes.forEach((h, i) => {
      const out = h.some(p => !inPoly(p[0], p[1], outer));
      const gap = polyGap(h, outer);
      if (out) problems.push({ code: 'cut_outside', i }); else if (gap < margin) problems.push({ code: 'cut_edge', i, gap: Math.round(gap) });
      for (let j = 0; j < i; j++) { const o2 = holes[j]; if (h.some(p => inPoly(p[0], p[1], o2)) || o2.some(p => inPoly(p[0], p[1], h))) problems.push({ code: 'cut_overlap', i, j }); else if (polyGap(h, o2) < margin) problems.push({ code: 'cut_close', i, j, gap: Math.round(polyGap(h, o2)) }); }
    });
    const k = s && s.outer && s.outer.kind;
    if (k === 'tri') { const h = triangleHeight(L, +s.outer.a1 || 60, +s.outer.a2 || 60); if (h > W + 0.5) problems.push({ code: 'tri_too_tall', h: Math.round(h) }); }
    const area = Math.abs(polyArea(outer)) - holes.reduce((a, h) => a + Math.abs(polyArea(h)), 0);
    return { outer, holes, perim: polyPerim(outer), holesPerim: holes.reduce((a, h) => a + polyPerim(h), 0), area, problems };
  }
  const isShaped = s => !!s && ((s.cuts && s.cuts.length) || (s.outer && (s.outer.kind && s.outer.kind !== 'rect' || s.outer.endL > 0 || s.outer.endR > 0 || s.outer.bowT > 0 || s.outer.bowB > 0 || (s.outer.corners || []).some(c => c && c.k && c.k !== 'none'))));
  /** R12 DXF of every panel laid out in a row: outer outline on layer CUT_OUTER, cut-outs on CUT_INNER (mm, Y up). */
  function dxfPanels(pnls) {
    const D = ['0', 'SECTION', '2', 'ENTITIES'];
    const poly = (pts, layer, ox, W) => { D.push('0', 'POLYLINE', '8', layer, '66', '1', '70', '1', '10', '0', '20', '0', '30', '0'); pts.forEach(p => D.push('0', 'VERTEX', '8', layer, '10', (ox + p[0]).toFixed(2), '20', (W - p[1]).toFixed(2), '30', '0')); D.push('0', 'SEQEND', '8', layer); };
    const text = (x, y, h, str) => D.push('0', 'TEXT', '8', 'LABELS', '10', x.toFixed(1), '20', y.toFixed(1), '30', '0', '40', h, '1', str);
    let ox = 0;
    for (const p of pnls) {
      const info = p.shape ? shapeInfo(p.L, p.W, p.shape) : { outer: [[0, 0], [p.L, 0], [p.L, p.W], [0, p.W]], holes: [] };
      poly(info.outer, 'CUT_OUTER', ox, p.W); info.holes.forEach(h => poly(h, 'CUT_INNER', ox, p.W));
      text(ox, -40, 25, `${p.name} ${p.L}x${p.W}x${p.T}`);
      ox += p.L + 60;
    }
    D.push('0', 'ENDSEC', '0', 'EOF');
    return D.join('\n');
  }

  /** Group identical panels into a cut list. */
  function cutList(pnls) {
    const map = new Map();
    for (const p of pnls) {
      if (p.glass) continue;
      const k = [p.matId, p.L, p.W, p.cutL, p.cutW, p.T, p.grain, p.edgeL, p.edgeW, p.role, p.shapeKey || ''].join('|');
      if (map.has(k)) { const e = map.get(k); e.qty++; e.names.push(p.name); }
      else map.set(k, Object.assign({}, p, { names: [p.name] }));
    }
    return [...map.values()].sort((a, b) => (a.matId > b.matId ? 1 : a.matId < b.matId ? -1 : b.L * b.W - a.L * a.W));
  }

  function hingeCount(h, R) {
    for (const [lim, n] of R.hingeTable) if (h <= lim) return n;
    return R.hingeTable[R.hingeTable.length - 1][1] + 1;
  }
  function hingePositions(h, n, R) {
    if (n <= 1) return [h / 2];
    const a = R.hingeEdgeOffset, b = h - R.hingeEdgeOffset, out = [];
    for (let i = 0; i < n; i++) out.push(r1(a + (b - a) * i / (n - 1)));
    return out;
  }

  function hardware(design, rules) {
    const R = Object.assign({}, DEFAULT_RULES, rules || {});
    const hw = [];
    const add = (key, name, qty, extra) => { const e = hw.find(h => h.key === key); if (e) e.qty += qty; else hw.push(Object.assign({ key, name, qty }, extra || {})); };
    const placements = [];
    let joints = 0, shelves = 0;
    const drawers = new Set();
    const O = hwOptions(design.params);
    const hingeKey = 'hinge_' + O.hingeAngle + (O.softClose ? '_sc_' : '_std_') + O.doorStyle;  // price falls back hinge_165_sc_half -> hinge_165_sc -> hinge_165 -> hinge
    const hingeName = `Concealed hinge 35 mm, ${HINGE_STYLES[O.doorStyle]}, ${O.hingeAngle}°${O.softClose ? ', soft-close' : ''}`;
    const handleKey = 'handle_' + O.handleType, handleName = HANDLE_TYPES[O.handleType];
    for (const b of design.boxes) {
      if (b.role === 'door') {
        if (b.glass && O.doorStyle !== 'inset') { /* glass doors use glass-door hinges */ }
        if (b.sliding) { add('slide_track', 'Sliding door track set', 0.5); if (O.handleType !== 'none') add(handleKey, handleName, 1); continue; }
        const n = O.hingesPerDoor > 0 ? O.hingesPerDoor : hingeCount(b.h, R);
        add(hingeKey, b.glass ? hingeName + ' (glass door)' : hingeName, n, { group: 'hinge' });
        placements.push({ boxId: b.id, name: b.name, type: 'hinge', side: b.hingeSide || 'L', positions: hingePositions(b.h, n, R), height: b.h, width: b.w, style: O.doorStyle });
        if (O.handleType !== 'none') add(handleKey, handleName, 1, { group: 'handle' });
      } else if (b.role === 'drawerFront') {
        if (O.handleType !== 'none') add(handleKey, handleName, b.w > 600 && O.handleType !== 'profile' ? 2 : 1, { group: 'handle' });
      } else if (b.role === 'drawerSide' && b.slide) {
        drawers.add(b.drawer);
        add('slide_' + O.slideType + '_' + b.slide, SLIDE_TYPES[O.slideType] + ' ' + b.slide + ' mm (pair)', 1, { length: b.slide, group: 'slide' });
      } else if (b.role === 'rod') {
        add('rail', 'Wardrobe rail (m)', b.w / 1000, { group: 'rail', unit: 'm' }); add('rail_bracket', 'Rail bracket', 2, { group: 'rail_bracket' });
      } else if (b.role === 'shelf') {
        if (b.fixed || b.structural) joints += 2; else shelves++;
      } else if (['side', 'top', 'bottom', 'partition', 'plinth', 'leg', 'apron', 'rail', 'drawerBack'].includes(b.role)) {
        joints += (b.role === 'side' || b.role === 'leg') ? 0 : 2;
      }
    }
    if (shelves) add('shelf_support', 'Shelf support pin', shelves * R.shelfSupportsPerShelf);
    const nHinge = hw.filter(h => h.group === 'hinge').reduce((s, h) => s + h.qty, 0);
    const nHandle = hw.filter(h => h.group === 'handle').reduce((s, h) => s + h.qty, 0);
    const nSlides = hw.filter(h => h.group === 'slide').reduce((s, h) => s + h.qty, 0);
    const screws = joints * R.screwsPerJoint + nHinge * R.screwsPerHinge + nSlides * R.screwsPerSlidePair + nHandle * R.screwsPerHandle;
    if (screws) add('screw', 'Screws (assorted)', screws);
    if (joints) add('cam', 'Confirmat / cam fittings', joints * 2);
    if (design.boxes.some(b => b.role === 'back')) add('back_nail', 'Back panel nails', 30);
    if (design.boxes.some(b => b.role === 'top') && design.boxes.some(b => b.role === 'leg')) add('bracket', 'Table top fixing bracket', 8);
    return { items: hw.map(h => Object.assign(h, { qty: h.unit === 'm' ? Math.round(h.qty * 100) / 100 : Math.ceil(h.qty) })), placements };
  }

  const HINGE_STYLES = { full: 'full overlay', half: 'half overlay', inset: 'inset' };
  const HANDLE_TYPES = { bar128: 'Bar handle 128 mm', bar160: 'Bar handle 160 mm', bar320: 'Bar handle 320 mm', knob: 'Knob', profile: 'Edge profile handle', none: 'No handle (push-to-open)' };
  const SLIDE_TYPES = { ball: 'Ball-bearing side slide', softclose: 'Soft-close side slide', undermount: 'Undermount slide' };
  function hwOptions(p) {
    p = p || {};
    return { doorStyle: HINGE_STYLES[p.doorStyle] ? p.doorStyle : 'full', hingeAngle: +p.hingeAngle === 165 ? 165 : +p.hingeAngle === 95 ? 95 : 110, softClose: p.softClose !== false && p.softClose !== 0,
      hingesPerDoor: +p.hingesPerDoor || 0, handleType: HANDLE_TYPES[p.handleType] ? p.handleType : 'bar128', slideType: SLIDE_TYPES[p.slideType] ? p.slideType : 'ball' };
  }
  /** price lookup: try full key, then drop trailing _segments (hinge_165_sc_half -> hinge_165_sc -> hinge_165 -> hinge) */
  function hwPrice(key, table) {
    table = table || {}; let k = key;
    while (k) { if (table[k] != null) return +table[k]; const i = k.lastIndexOf('_'); if (i < 0) break; k = k.slice(0, i); }
    return 0;
  }

  function warnings(design, materials, rules, sheetMax) {
    const R = Object.assign({}, DEFAULT_RULES, rules || {});
    const w = [];
    const push = (level, code, msg, boxId, data) => w.push({ level, code, msg, boxId, data: data || {} });
    for (const b of design.boxes) {
      if (!(b.w > 0 && b.h > 0 && b.d > 0)) { push('error', 'dim', `${b.name}: dimension is zero or negative`, b.id, { name: b.name }); continue; }
      const m = materials[resolveMaterial(b, design)] || {};
      const dims = [b.w, b.h, b.d].sort((a, c) => c - a);
      if (isShaped(b.shape)) {
        const si = shapeInfo(dims[0], dims[1], b.shape), n = i => i + 1;
        si.problems.forEach(pr => {
          const d = Object.assign({ name: b.name }, pr, { i: n(pr.i), j: pr.j != null ? n(pr.j) : undefined });
          if (pr.code === 'cut_outside') push('error', 'cut_outside', `${b.name}: cut-out ${d.i} goes outside the panel`, b.id, d);
          else if (pr.code === 'cut_overlap') push('error', 'cut_overlap', `${b.name}: cut-outs ${d.i} and ${d.j} overlap`, b.id, d);
          else if (pr.code === 'cut_edge') push('warn', 'cut_edge', `${b.name}: cut-out ${d.i} leaves only ${pr.gap} mm to the edge`, b.id, d);
          else if (pr.code === 'cut_close') push('warn', 'cut_close', `${b.name}: only ${pr.gap} mm between cut-outs ${d.i} and ${d.j}`, b.id, d);
          else if (pr.code === 'tri_too_tall') push('error', 'tri_too_tall', `${b.name}: the triangle is ${pr.h} mm tall but the panel is only ${Math.round(dims[1])} mm wide`, b.id, d);
        });
        push('info', 'shaped_blank', `${b.name}: shaped panel — cut a ${Math.round(dims[0])}×${Math.round(dims[1])} blank, then cut the shape on CNC or with a jigsaw/router`, b.id, { name: b.name, L: Math.round(dims[0]), W: Math.round(dims[1]) });
      }
      if (b.role === 'shelf' && !b.fixed) {
        const span = b.w, lim = (R.maxShelfSpan[m.type] || 800) * ((m.thickness || 18) / 18);
        if (span > lim) push('warn', 'shelf_span', `${b.name}: ${Math.round(span)} mm span exceeds ${Math.round(lim)} mm guidance — add a partition or support`, b.id, { name: b.name, span: Math.round(span), lim: Math.round(lim) });
      }
      if (['side', 'top', 'bottom', 'partition'].includes(b.role) && (m.thickness || dims[2]) < R.minCarcassT)
        push('warn', 'thin', `${b.name}: ${dims[2]} mm is thinner than ${R.minCarcassT} mm carcass guidance`, b.id, { name: b.name, t: dims[2], min: R.minCarcassT });
      if (b.role === 'door' && !b.sliding) {
        if (b.w > R.maxDoorWidth) push('warn', 'door_wide', `${b.name}: ${Math.round(b.w)} mm wide — over ${R.maxDoorWidth} mm, consider two doors`, b.id, { name: b.name, w: Math.round(b.w), max: R.maxDoorWidth });
        if (dims[2] < R.minHingeDoorT) push('warn', 'hinge_t', `${b.name}: ${dims[2]} mm thick — 35 mm cup hinges need at least ${R.minHingeDoorT} mm`, b.id, { name: b.name, t: dims[2], min: R.minHingeDoorT });
        const O = hwOptions(design.params);
        if (O.hingesPerDoor > 0 && O.hingesPerDoor < hingeCount(b.h, R)) push('warn', 'hinge_few', `${b.name}: ${O.hingesPerDoor} hinges chosen, rule table suggests ${hingeCount(b.h, R)} for ${Math.round(b.h)} mm height`, b.id, { name: b.name, n: O.hingesPerDoor, need: hingeCount(b.h, R), h: Math.round(b.h) });
        if (b.glass && O.doorStyle === 'inset') push('warn', 'hinge_glass', `${b.name}: glass door with inset hinge — check that a glass-door inset hinge is available`, b.id, { name: b.name });
        if (b.h > R.hingeTable[R.hingeTable.length - 1][0]) push('warn', 'hinge_h', `${b.name}: ${Math.round(b.h)} mm tall — beyond hinge table, check hinge count`, b.id, { name: b.name, h: Math.round(b.h) });
      }
      if (sheetMax && !m.linear && dims[2] < 50 && b.role === 'back' && R.splitBack && splitForSheet(b, m, R)) {
        const n = splitForSheet(b, m, R).length;
        push('info', 'back_split', `${b.name}: ${dims[0]}×${dims[1]} mm is larger than the sheet — cut in ${n} strips joined on a rail`, b.id, { name: b.name, n, L: dims[0], W: dims[1] });
      } else if (sheetMax && !m.linear && dims[2] < 50) {
        const [SL, SW] = sheetMax[resolveMaterial(b, design)] || [];
        if (SL && !fitsSheet(dims[0], dims[1], SL, SW, b.grain != null ? b.grain : m.grain))
          push('error', 'oversize', `${b.name}: ${dims[0]}×${dims[1]} mm does not fit a ${SL}×${SW} sheet`, b.id, { name: b.name, L: dims[0], W: dims[1], SL, SW });
      }
    }
    if (R.doorGap < 2) push('warn', 'door_gap', `Door gap ${R.doorGap} mm is below 2 mm — doors may rub`, undefined, { gap: R.doorGap });
    const sides = design.boxes.filter(b => b.role === 'drawerSide' && b.slide);
    for (const s of sides) {
      const front = design.boxes.find(b => b.role === 'drawerFront' && b.drawer === s.drawer);
      if (s.d > design.params.D - R.backT) push('error', 'slide_depth', `Drawer ${s.drawer + 1}: slide ${s.slide} mm longer than cabinet depth`, s.id, { n: s.drawer + 1, slide: s.slide });
      if (front && front.w < 200) push('warn', 'drawer_narrow', `Drawer ${s.drawer + 1}: front narrower than 200 mm`, s.id, { n: s.drawer + 1 });
    }
    const bays = design.boxes.filter(b => b.role === 'drawerBack');
    for (const b of bays) if (b.w < 100) push('error', 'drawer_clear', `${b.name}: inner width ${Math.round(b.w)} mm too small for slide clearance`, b.id, { name: b.name, w: Math.round(b.w) });
    // overlap check between doors of same plane
    const doors = design.boxes.filter(b => b.role === 'door' && !b.sliding);
    for (let i = 0; i < doors.length; i++) for (let j = i + 1; j < doors.length; j++) {
      const a = doors[i], c = doors[j];
      if (a.x < c.x + c.w - 0.5 && c.x < a.x + a.w - 0.5 && a.y < c.y + c.h - 0.5 && c.y < a.y + a.h - 0.5 && Math.abs(a.z - c.z) < 1)
        push('error', 'door_clash', `${a.name} overlaps ${c.name} — no clearance`, a.id, { name: a.name, other: c.name });
    }
    return w;
  }

  function fitsSheet(L, W, SL, SW, grain) {
    if (L <= SL && W <= SW) return true;
    if (!grain && L <= SW && W <= SL) return true;
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* 2D cutting optimisation: MaxRects (CNC nesting) + Guillotine (saw)  */
  /* ------------------------------------------------------------------ */
  /**
   * stock: [{id, kind:'remnant'|'sheet', L, W, grain:bool, defects:[{x,y,w,h}], serial?, unlimited?}]
   * parts: [{id,name,L,W,qty,grain}]  (L along grain if grain)
   * opts: {kerf, trim, mode:'guillotine'|'nesting', minRemnant:{L,W}}
   * Coordinates on bin: x along sheet length (L), y along sheet width (W).
   */
  function optimize(parts, stock, opts) {
    opts = Object.assign({ kerf: 4, trim: 10, mode: 'guillotine', minRemnant: DEFAULT_RULES.minRemnant, tries: 'all' }, opts || {});
    const items = [];
    for (const p of parts) for (let i = 0; i < (p.qty || 1); i++) items.push({ pid: p.id, name: p.name, L: p.L, W: p.W, grain: !!p.grain, n: i + 1 });
    const orders = {
      area: (a, b) => b.L * b.W - a.L * a.W,
      long: (a, b) => Math.max(b.L, b.W) - Math.max(a.L, a.W) || b.L * b.W - a.L * a.W,
      short: (a, b) => Math.min(b.L, b.W) - Math.min(a.L, a.W) || b.L * b.W - a.L * a.W,
      perim: (a, b) => (b.L + b.W) - (a.L + a.W)
    };
    const heur = opts.mode === 'nesting' ? ['bssf', 'baf', 'bl'] : ['bssf', 'baf', 'blsf'];
    let best = null;
    for (const ok of Object.keys(orders)) for (const h of heur) for (const split of (opts.mode === 'nesting' ? ['-'] : ['sas', 'las', 'h', 'v'])) {
      const sorted = items.slice().sort(orders[ok]);
      const res = packAll(sorted, stock, opts, h, split);
      const sc = score(res);
      if (!best || sc < best.sc) best = { sc, res, cfg: ok + '/' + h + '/' + split };
    }
    const res = best.res;
    res.config = best.cfg;
    return summarize(res, opts);
  }

  function score(res) {
    const newSheets = res.bins.filter(b => b.kind === 'sheet').length;
    const remUsedArea = res.bins.filter(b => b.kind === 'remnant').reduce((s, b) => s + b.L * b.W, 0);
    const partsOnRem = res.bins.filter(b => b.kind === 'remnant').reduce((s, b) => s + b.placed.reduce((q, p) => q + p.w * p.h, 0), 0);
    const last = res.bins.filter(b => b.kind === 'sheet').slice(-1)[0];
    const lastFill = last ? last.placed.reduce((q, p) => q + p.w * p.h, 0) / (last.L * last.W) : 0;
    // primary: unplaced, new sheets; then prefer more parts on remnants, less remnant area consumed; then emptier last sheet (bigger reusable offcut)
    return res.unplaced.length * 1e15 + newSheets * 1e12 - partsOnRem + remUsedArea * 0.001 + lastFill * 1e3;
  }

  function makeBin(s, opts, mode, split) {
    const k = opts.kerf, t = s.kind === 'remnant' ? 0 : opts.trim;
    // usable area; add kerf so that last part flush to the edge needs no trailing kerf
    const UL = s.L - 2 * t + k, UW = s.W - 2 * t + k;
    const bin = { stockId: s.id, serial: s.serial, kind: s.kind, L: s.L, W: s.W, grain: s.grain !== false, trim: t, placed: [], cuts: [], free: [{ x: t, y: t, w: UL, h: UW }], mode, split };
    if (s.defects && s.defects.length) {
      for (const d of s.defects) occupy(bin, { x: d.x, y: d.y, w: d.w + k, h: d.h + k });
      if (mode === 'guillotine') { // guillotine needs disjoint free list: keep the largest clean rectangle only
        bin.free.sort((a, b) => b.w * b.h - a.w * a.h); bin.free = bin.free.slice(0, 1);
      }
    }
    return bin;
  }

  function packAll(items, stock, opts, heur, split) {
    const bins = [];
    const rem = stock.filter(s => s.kind === 'remnant').sort((a, b) => a.L * a.W - b.L * b.W);
    for (const s of rem) bins.push(makeBin(s, opts, opts.mode, split));
    const sheetDefs = stock.filter(s => s.kind === 'sheet');
    const unplaced = [];
    for (const it of items) {
      let placed = false;
      // best fit among already open bins (remnants first by order)
      let bestFit = null;
      for (const b of bins) {
        const f = findPos(b, it, opts.kerf, heur);
        if (f && (!bestFit || (b.kind === 'remnant' && bestFit.bin.kind !== 'remnant') || (b.kind === bestFit.bin.kind && f.score < bestFit.f.score))) bestFit = { bin: b, f };
      }
      if (bestFit) { place(bestFit.bin, it, bestFit.f, opts.kerf); placed = true; }
      else {
        for (const s of sheetDefs) {
          const nb = makeBin(s, opts, opts.mode, split);
          const f = findPos(nb, it, opts.kerf, heur);
          if (f) { bins.push(nb); place(nb, it, f, opts.kerf); placed = true; break; }
        }
      }
      if (!placed) unplaced.push(it);
    }
    return { bins: bins.filter(b => b.placed.length), unplaced, opts };
  }

  function findPos(bin, it, k, heur) {
    let best = null;
    const tryOri = (w, h, rot) => {
      const W = w + k, H = h + k;
      for (const f of bin.free) {
        if (W <= f.w + 1e-6 && H <= f.h + 1e-6) {
          const lw = f.w - W, lh = f.h - H;
          let sc;
          if (heur === 'bssf') sc = Math.min(lw, lh) * 1e6 + Math.max(lw, lh);
          else if (heur === 'blsf') sc = Math.max(lw, lh) * 1e6 + Math.min(lw, lh);
          else if (heur === 'baf') sc = (f.w * f.h - W * H) * 1e3 + Math.min(lw, lh);
          else sc = f.y * 1e7 + f.x; // bottom-left
          if (!best || sc < best.score) best = { f, x: f.x, y: f.y, w, h, rot, score: sc };
        }
      }
    };
    // sheet grain runs along L (x). A grain part must keep its L along x.
    tryOri(it.L, it.W, false);
    if (!(it.grain && bin.grain)) tryOri(it.W, it.L, true);
    return best;
  }

  function place(bin, it, pos, k) {
    const rect = { x: pos.x, y: pos.y, w: pos.w, h: pos.h, name: it.name, pid: it.pid, n: it.n, rot: pos.rot };
    bin.placed.push(rect);
    const R = { x: pos.x, y: pos.y, w: pos.w + k, h: pos.h + k };
    if (bin.mode === 'guillotine') guillotineSplit(bin, pos.f, R);
    else occupy(bin, R);
  }

  function guillotineSplit(bin, f, R) {
    bin.free.splice(bin.free.indexOf(f), 1);
    const rw = f.w - R.w, rh = f.h - R.h;
    let horizontal; // horizontal = cut across full width of f along y = R.y+R.h first
    switch (bin.split) {
      case 'h': horizontal = true; break;
      case 'v': horizontal = false; break;
      case 'las': horizontal = rw > rh; break;
      default: horizontal = rw <= rh; // sas: split along shorter leftover axis
    }
    if (horizontal) {
      // first cut: line y = R.y + R.h spanning f.w ; second: x = R.x + R.w spanning R.h
      if (rh > 0) { bin.free.push({ x: f.x, y: f.y + R.h, w: f.w, h: rh }); bin.cuts.push({ x1: f.x, y1: R.y + R.h, x2: f.x + f.w, y2: R.y + R.h }); }
      if (rw > 0) { bin.free.push({ x: f.x + R.w, y: f.y, w: rw, h: R.h }); bin.cuts.push({ x1: R.x + R.w, y1: f.y, x2: R.x + R.w, y2: f.y + R.h }); }
    } else {
      if (rw > 0) { bin.free.push({ x: f.x + R.w, y: f.y, w: rw, h: f.h }); bin.cuts.push({ x1: R.x + R.w, y1: f.y, x2: R.x + R.w, y2: f.y + f.h }); }
      if (rh > 0) { bin.free.push({ x: f.x, y: f.y + R.h, w: R.w, h: rh }); bin.cuts.push({ x1: f.x, y1: R.y + R.h, x2: f.x + R.w, y2: R.y + R.h }); }
    }
    mergeFree(bin);
  }

  function mergeFree(bin) { // merge adjacent free rects with shared full edge (guillotine-safe)
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < bin.free.length; i++) for (let j = i + 1; j < bin.free.length; j++) {
        const a = bin.free[i], b = bin.free[j];
        if (a.y === b.y && a.h === b.h && (a.x + a.w === b.x || b.x + b.w === a.x)) { a.x = Math.min(a.x, b.x); a.w += b.w; bin.free.splice(j, 1); merged = true; break outer; }
        if (a.x === b.x && a.w === b.w && (a.y + a.h === b.y || b.y + b.h === a.y)) { a.y = Math.min(a.y, b.y); a.h += b.h; bin.free.splice(j, 1); merged = true; break outer; }
      }
    }
  }

  // MaxRects occupancy update
  function occupy(bin, R) {
    const nf = [];
    for (const f of bin.free) {
      if (R.x >= f.x + f.w || R.x + R.w <= f.x || R.y >= f.y + f.h || R.y + R.h <= f.y) { nf.push(f); continue; }
      if (R.x > f.x) nf.push({ x: f.x, y: f.y, w: R.x - f.x, h: f.h });
      if (R.x + R.w < f.x + f.w) nf.push({ x: R.x + R.w, y: f.y, w: f.x + f.w - R.x - R.w, h: f.h });
      if (R.y > f.y) nf.push({ x: f.x, y: f.y, w: f.w, h: R.y - f.y });
      if (R.y + R.h < f.y + f.h) nf.push({ x: f.x, y: R.y + R.h, w: f.w, h: f.y + f.h - R.y - R.h });
    }
    // prune contained
    bin.free = nf.filter((a, i) => !nf.some((b, j) => j !== i && b.x <= a.x && b.y <= a.y && b.x + b.w >= a.x + a.w && b.y + b.h >= a.y + a.h && (j < i || !(a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h))));
  }

  function summarize(res, opts) {
    const k = opts.kerf, minR = opts.minRemnant;
    let stockArea = 0, partArea = 0, offcutArea = 0;
    const sheets = res.bins.map((b, i) => {
      const area = b.L * b.W;
      const pa = b.placed.reduce((s, p) => s + p.w * p.h, 0);
      // disjoint leftover rectangles worth keeping
      let free = b.free.map(f => ({ x: f.x, y: f.y, w: f.w - k, h: f.h - k }))
        .map(f => clipToSheet(f, b)).filter(f => f.w > 0 && f.h > 0);
      free.sort((a, c) => c.w * c.h - a.w * a.h);
      const chosen = [];
      for (const f of free) {
        const L = Math.max(f.w, f.h), W = Math.min(f.w, f.h);
        if (L < minR.L || W < minR.W) continue;
        if (chosen.some(c => !(f.x >= c.x + c.w || f.x + f.w <= c.x || f.y >= c.y + c.h || f.y + f.h <= c.y))) continue;
        chosen.push(Object.assign({}, f, { L: Math.floor(L), W: Math.floor(W) }));
      }
      const oa = chosen.reduce((s, c) => s + c.w * c.h, 0);
      stockArea += area; partArea += pa; offcutArea += oa;
      return {
        index: i + 1, kind: b.kind, stockId: b.stockId, serial: b.serial, L: b.L, W: b.W, trim: b.trim, placed: b.placed, cuts: b.cuts,
        offcuts: chosen, partArea: pa, utilization: pa / area, wasteArea: area - pa - oa
      };
    });
    const wasteArea = stockArea - partArea - offcutArea;
    return {
      mode: opts.mode, kerf: k, trim: opts.trim, config: res.config, sheets,
      newSheets: sheets.filter(s => s.kind === 'sheet').length,
      remnantsUsed: sheets.filter(s => s.kind === 'remnant').length,
      unplaced: res.unplaced, stockArea, partArea, offcutArea, wasteArea,
      wastePct: stockArea ? 100 * wasteArea / stockArea : 0,
      utilizationPct: stockArea ? 100 * partArea / stockArea : 0
    };
  }
  function clipToSheet(f, b) {
    const x2 = Math.min(f.x + f.w, b.L - b.trim), y2 = Math.min(f.y + f.h, b.W - b.trim);
    return { x: f.x, y: f.y, w: x2 - f.x, h: y2 - f.y };
  }

  /** Human-readable cutting instructions */
  const INSTR = {
    en: { sheet: 'SHEET', rem: 'Remnant', newS: 'New sheet', trim: t => `, trim ${t} mm each edge`, cut: 'Cut', rip: 'rip', cross: 'cross-cut',
      ripAt: (y, a, b) => `at ${y} mm from the long edge, from ${a} to ${b} mm`, crossAt: (x, a, b) => `at ${x} mm from the short edge, from ${a} to ${b} mm`,
      rot: ' (rotated)', at: 'at', keep: (l, w) => `Keep offcut ${l}×${w} mm (register as remnant)`, notPlaced: 'NOT PLACED', mm: 'mm' },
    am: { sheet: 'ሉህ', rem: 'ቁርጥራጭ', newS: 'አዲስ ሉህ', trim: t => `፣ በየጠርዙ ${t} ሚሜ ይጸዳል`, cut: 'ቁርጥ', rip: 'በርዝመት', cross: 'በስፋት',
      ripAt: (y, a, b) => `ከረጅሙ ጠርዝ ${y} ሚሜ ላይ፣ ከ${a} እስከ ${b} ሚሜ`, crossAt: (x, a, b) => `ከአጭሩ ጠርዝ ${x} ሚሜ ላይ፣ ከ${a} እስከ ${b} ሚሜ`,
      rot: ' (የዞረ)', at: 'ቦታ', keep: (l, w) => `${l}×${w} ሚሜ ቁርጥራጭ አስቀምጥ (እንደ ቁርጥራጭ መዝግብ)`, notPlaced: 'ያልተቀመጡ', mm: 'ሚሜ' }
  };
  /** Human-readable cutting instructions. opts: { lang: 'en'|'am', name: fn to translate part names } */
  function instructions(result, opts) {
    opts = opts || {}; const T = INSTR[opts.lang] || INSTR.en, nm = opts.name || (x => x);
    const lines = [];
    for (const s of result.sheets) {
      const src = s.kind === 'remnant' ? `${T.rem} ${s.serial || s.stockId}` : T.newS;
      lines.push(`${T.sheet} ${s.index} — ${src} ${s.L}×${s.W} ${T.mm}${s.trim ? T.trim(s.trim) : ''}`);
      if (result.mode === 'guillotine') s.cuts.forEach((c, i) => {
        const along = c.y1 === c.y2 ? T.ripAt(r1(c.y2), r1(c.x1), r1(c.x2)) : T.crossAt(r1(c.x1), r1(c.y1), r1(c.y2));
        lines.push(`  ${T.cut} ${i + 1}: ${c.y1 === c.y2 ? T.rip : T.cross} ${along}`);
      });
      s.placed.forEach(p => lines.push(`  • ${nm(p.name)}: ${p.rot ? p.h + '×' + p.w + T.rot : p.w + '×' + p.h} ${T.at} x=${r1(p.x)}, y=${r1(p.y)}`));
      s.offcuts.forEach(o => lines.push(`  ↺ ${T.keep(o.L, o.W)}`));
    }
    if (result.unplaced.length) lines.push(`${T.notPlaced}: ${result.unplaced.map(u => nm(u.name) + ' ' + u.L + '×' + u.W).join(', ')}`);
    return lines;
  }

  /* ------------------------------------------------------------------ */
  /* 1D optimisation for solid wood / linear stock                       */
  /* ------------------------------------------------------------------ */
  function optimize1D(pieces, stockLen, kerf, endTrim) {
    kerf = kerf == null ? 4 : kerf; endTrim = endTrim || 0;
    const usable = stockLen - 2 * endTrim;
    const items = [];
    for (const p of pieces) for (let i = 0; i < (p.qty || 1); i++) items.push({ name: p.name, len: p.len });
    items.sort((a, b) => b.len - a.len);
    const bars = [], unplaced = [];
    for (const it of items) {
      if (it.len > usable) { unplaced.push(it); continue; }
      let best = null;
      for (const b of bars) { const left = b.left - it.len - (b.cuts.length ? kerf : 0); if (left >= 0 && (!best || left < best.left2)) best = { b, left2: left }; }
      if (best) { best.b.left = best.left2; best.b.cuts.push(it); }
      else bars.push({ cuts: [it], left: usable - it.len });
    }
    const used = items.filter(i => !unplaced.includes(i)).reduce((s, i) => s + i.len, 0);
    return { bars, unplaced, stockLen, totalLen: bars.length * stockLen, used, wastePct: bars.length ? 100 * (1 - used / (bars.length * stockLen)) : 0 };
  }

  /* ------------------------------------------------------------------ */
  /* Remnants                                                            */
  /* ------------------------------------------------------------------ */
  const COLOR_CODES = { white: 'WH', black: 'BK', oak: 'OK', walnut: 'WN', grey: 'GR', gray: 'GR', beige: 'BG', raw: 'RW', natural: 'NT', cherry: 'CH', wenge: 'WG', teak: 'TK', brown: 'BR', red: 'RD', blue: 'BL', green: 'GN', cream: 'CR' };
  function colorCode(c) { c = (c || '').toLowerCase().trim(); return COLOR_CODES[c] || (c.replace(/[^a-z]/g, '').slice(0, 2).toUpperCase() || 'XX'); }
  function serial(type, thickness, color, seq) { return `${type}-${Math.round(thickness)}-${colorCode(color)}-${String(seq).padStart(6, '0')}`; }

  /** Find remnants that can serve parts of a material. Returns candidates sorted by usefulness. */
  function matchRemnants(parts, remnants, material) {
    const cands = [];
    for (const r of remnants) {
      if (r.status !== 'Available') continue;
      if (r.type !== material.type || Math.round(r.thickness) !== Math.round(material.thickness)) continue;
      if (colorCode(r.color) !== colorCode(material.color)) continue;
      const fits = parts.filter(p => fitsSheet(p.L, p.W, Math.max(r.L, r.W) - (r.defects && r.defects.length ? 0 : 0), Math.min(r.L, r.W), p.grain && r.grain !== 'none'));
      if (!fits.length) continue;
      const fitArea = fits.reduce((s, p) => s + p.L * p.W * (p.qty || 1), 0);
      cands.push({ remnant: r, fits: fits.map(p => p.name), coverage: Math.min(1, fitArea / (r.L * r.W)) });
    }
    return cands.sort((a, b) => b.coverage - a.coverage);
  }

  function remnantStock(r) {
    // remnant stored as L >= W; grain along L unless 'none'
    const L = Math.max(r.L, r.W), W = Math.min(r.L, r.W);
    return { id: r.id, serial: r.serial, kind: 'remnant', L, W, grain: r.grain !== 'none', defects: r.defects || [] };
  }

  /* ------------------------------------------------------------------ */
  /* Costing                                                             */
  /* ------------------------------------------------------------------ */
  function costing(input) {
    const c = Object.assign({ remnantValuePct: 50, laborRate: 120, marginPct: 30, vatPct: 15, discount: 0, transport: 0, installation: 0, other: 0, finishPerM2: 0 }, input);
    const lines = [];
    let board = 0, remnant = 0;
    for (const m of c.sheetUse || []) { board += m.newSheets * m.sheetPrice; remnant += m.remnantArea / (m.sheetL * m.sheetW) * m.sheetPrice * c.remnantValuePct / 100; }
    const edge = (c.edgeMeters || 0) * (c.edgePrice || 0);
    const hw = (c.hardware || []).reduce((s, h) => s + h.qty * (h.price || 0), 0);
    const solid = c.solidCost || 0;
    const labor = (c.minutes || 0) / 60 * c.laborRate;
    const finish = (c.finishArea || 0) * c.finishPerM2;
    const production = board + remnant + edge + hw + solid + labor + finish + c.transport + c.installation + c.other;
    const priceBeforeTax = c.marginPct >= 100 ? production * 2 : production / (1 - c.marginPct / 100);
    const afterDisc = Math.max(0, priceBeforeTax - c.discount);
    // VAT: 'add' = price + VAT on top, 'included' = the price already includes VAT, 'none' = no VAT (not VAT-registered)
    const vm = ['add', 'included', 'none'].includes(c.vatMode) ? c.vatMode : 'add', vr = (+c.vatPct || 0) / 100;
    let net = afterDisc, vat = afterDisc * vr, total = afterDisc + vat;
    if (vm === 'included') { total = afterDisc; net = vr ? afterDisc / (1 + vr) : afterDisc; vat = total - net; }
    else if (vm === 'none') { vat = 0; total = afterDisc; }
    const profit = net - production;
    return {
      board: rnd(board), remnant: rnd(remnant), edge: rnd(edge), hardware: rnd(hw), solid: rnd(solid), labor: rnd(labor), finish: rnd(finish),
      transport: rnd(c.transport), installation: rnd(c.installation), other: rnd(c.other), production: rnd(production),
      priceBeforeTax: rnd(priceBeforeTax), discount: rnd(c.discount), net: rnd(net), vat: rnd(vat), total: rnd(total), vatMode: vm, vatPct: vm === 'none' ? 0 : +c.vatPct || 0,
      profit: rnd(profit), marginPct: net ? rnd(100 * profit / net) : 0
    };
  }
  function rnd(v) { return Math.round(v * 100) / 100; }

  function productionMinutes(pnls, hwItems, rules) {
    const R = Object.assign({}, DEFAULT_RULES, rules || {});
    const n = pnls.length, edgeM = pnls.reduce((s, p) => s + p.edgeLen, 0) / 1000;
    const nHw = hwItems.filter(h => !['screw', 'back_nail', 'cam'].includes(h.key)).reduce((s, h) => s + h.qty, 0);
    const visible = pnls.filter(p => ['door', 'drawerFront', 'side', 'top'].includes(p.role)).reduce((s, p) => s + p.L * p.W, 0) / 1e6;
    const parts = { setup: R.tSetup, cutting: n * R.tCutPerPart, edging: edgeM * R.tEdgePerM, drilling: nHw * R.tDrillPerHw, assembly: n * R.tAssemblyPerPart, finishing: visible * R.tFinishPerM2 };
    const total = Object.values(parts).reduce((a, b) => a + b, 0);
    return { parts, total: Math.round(total), finishArea: rnd(visible) };
  }

  /* ------------------------------------------------------------------ */
  /* Full project analysis                                               */
  /* ------------------------------------------------------------------ */
  function analyse(design, ctx) {
    const { materials, remnants = [], rules, cut = {}, prices = {} } = ctx;
    const R = Object.assign({}, DEFAULT_RULES, rules || {});
    const pnls = panels(design, materials, R);
    const list = cutList(pnls);
    const hw = hardware(design, R);
    const sheetMax = {};
    for (const id in materials) sheetMax[id] = [materials[id].sheetL, materials[id].sheetW];
    const warns = warnings(design, materials, R, sheetMax);
    const groups = {};
    for (const p of list) (groups[p.matId] = groups[p.matId] || []).push(p);
    const plans = [], sheetUse = [];
    let solidCost = 0;
    const reserved = new Set(design.reservedRemnants || []);
    for (const matId in groups) {
      const m = materials[matId];
      if (!m) { warns.push({ level: 'error', code: 'nomat', msg: `Material ${matId} not configured`, data: { mat: matId } }); continue; }
      const parts = groups[matId].map((p, i) => ({ id: matId + i, name: p.names.length > 1 ? p.name.replace(/\s*[\dLR.]+$/, '') : p.name, L: p.cutL != null ? p.cutL : p.L, W: p.cutW != null ? p.cutW : p.W, qty: p.qty, grain: p.grain }));
      if (m.linear) {
        const pieces = parts.map(p => ({ name: p.name, len: p.L, qty: p.qty }));
        const r1d = optimize1D(pieces, m.sheetL, cut.kerf ?? 4, 10);
        solidCost += r1d.bars.length * m.price;
        plans.push({ matId, material: m, linear: true, result: r1d });
        continue;
      }
      const cands = matchRemnants(parts, remnants.filter(r => r.status === 'Available' || reserved.has(r.id)).map(r => reserved.has(r.id) ? Object.assign({}, r, { status: 'Available' }) : r), m);
      const useRem = cut.useRemnants !== false ? cands.map(c => remnantStock(c.remnant)) : [];
      const stock = useRem.concat([{ id: 'sheet-' + matId, kind: 'sheet', L: m.sheetL, W: m.sheetW, grain: !!m.grain }]);
      const res = optimize(parts, stock, { kerf: cut.kerf ?? 4, trim: cut.trim ?? 10, mode: cut.mode || 'guillotine', minRemnant: R.minRemnant });
      const remArea = res.sheets.filter(s => s.kind === 'remnant').reduce((s, b) => s + b.L * b.W, 0);
      sheetUse.push({ matId, newSheets: res.newSheets, sheetPrice: m.price, sheetL: m.sheetL, sheetW: m.sheetW, remnantArea: remArea });
      plans.push({ matId, material: m, result: res, candidates: cands });
      if (res.unplaced.length) warns.push({ level: 'error', code: 'unplaced', msg: `${res.unplaced.length} part(s) of ${m.name} cannot fit any sheet`, data: { n: res.unplaced.length, mat: m.name } });
    }
    const edgeMeters = rnd(pnls.reduce((s, p) => s + p.edgeLen, 0) / 1000 * (1 + R.edgeWastePct / 100));
    const time = productionMinutes(pnls, hw.items, R);
    const hwPriced = hw.items.map(h => Object.assign({}, h, { price: hwPrice(h.key, prices.hardware) }));
    const cost = costing(Object.assign({}, prices, { sheetUse, edgeMeters, edgePrice: prices.edgePrice || 0, hardware: hwPriced, minutes: time.total, finishArea: time.finishArea, solidCost }));
    return { panels: pnls, cutList: list, hardware: hw, warnings: warns, plans, edgeMeters, time, cost, hwPriced };
  }

  /* ------------------------------------------------------------------ */
  /* CSV / SVG / DXF export                                              */
  /* ------------------------------------------------------------------ */
  function csv(rows) {
    return rows.map(r => r.map(v => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',')).join('\r\n');
  }

  function dxfFromBoxes(boxes, view) {
    // Simple R12 DXF of the outlines in the chosen orthographic view (mm)
    const lines = ['0', 'SECTION', '2', 'ENTITIES'];
    const proj = b => view === 'side' ? [b.z, b.y, b.d, b.h] : view === 'top' ? [b.x, b.z, b.w, b.d] : [b.x, b.y, b.w, b.h];
    for (const b of boxes) {
      const [x, y, w, h] = proj(b);
      const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
      for (let i = 0; i < 4; i++) lines.push('0', 'LINE', '8', b.role, '10', pts[i][0], '20', pts[i][1], '30', 0, '11', pts[i + 1][0], '21', pts[i + 1][1], '31', 0);
    }
    lines.push('0', 'ENDSEC', '0', 'EOF');
    return lines.join('\n');
  }

  function dxfFromSheet(sheet) {
    const L = ['0', 'SECTION', '2', 'ENTITIES'];
    const rect = (x, y, w, h, layer) => { const p = [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]; for (let i = 0; i < 4; i++) L.push('0', 'LINE', '8', layer, '10', p[i][0], '20', p[i][1], '30', 0, '11', p[i + 1][0], '21', p[i + 1][1], '31', 0); };
    rect(0, 0, sheet.L, sheet.W, 'SHEET');
    sheet.placed.forEach(p => rect(p.x, p.y, p.w, p.h, 'PARTS'));
    L.push('0', 'ENDSEC', '0', 'EOF');
    return L.join('\n');
  }

  /* ------------------------------------------------------------------ */
  /* QR code encoder (byte mode, ECC level M, versions 1–10)             */
  /* ------------------------------------------------------------------ */
  const QR = (function () {
    // [total codewords, ec per block, blocks group1, data per block g1, blocks g2, data per block g2] for level M
    const TABLE_M = [null,
      [26, 10, 1, 16, 0, 0], [44, 16, 1, 28, 0, 0], [70, 26, 1, 44, 0, 0], [100, 18, 2, 32, 0, 0], [134, 24, 2, 43, 0, 0],
      [172, 16, 4, 27, 0, 0], [196, 18, 4, 31, 0, 0], [242, 22, 2, 38, 2, 39], [292, 22, 3, 36, 2, 37], [346, 26, 4, 43, 1, 44]];
    const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
    const EXP = new Array(512), LOG = new Array(256);
    (function () { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
    const mul = (a, b) => (a && b) ? EXP[LOG[a] + LOG[b]] : 0;
    function rsGen(n) { let g = [1]; for (let i = 0; i < n; i++) { const ng = new Array(g.length + 1).fill(0); for (let j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= mul(g[j], EXP[i]); } g = ng; } return g; }
    function rsEncode(data, n) { const g = rsGen(n), res = data.concat(new Array(n).fill(0)); for (let i = 0; i < data.length; i++) { const c = res[i]; if (c) for (let j = 0; j < g.length; j++) res[i + j] ^= mul(g[j], c); } return res.slice(data.length); }
    function utf8(s) { return Array.from(unescape(encodeURIComponent(s))).map(c => c.charCodeAt(0)); }
    function encode(text) {
      const bytes = utf8(text);
      let ver = 0;
      for (let v = 1; v <= 10; v++) { const t = TABLE_M[v]; const cap = t[2] * t[3] + t[4] * t[5]; const need = 4 + (v < 10 ? 8 : 16) + bytes.length * 8; if (need <= cap * 8) { ver = v; break; } }
      if (!ver) throw new Error('QR text too long');
      const t = TABLE_M[ver], dataCap = t[2] * t[3] + t[4] * t[5];
      const bits = [];
      const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
      put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));
      put(0, Math.min(4, dataCap * 8 - bits.length));
      while (bits.length % 8) bits.push(0);
      const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
      for (let p = 0; data.length < dataCap; p++) data.push(p % 2 ? 0x11 : 0xEC);
      // blocks
      const blocks = [], ecs = []; let off = 0;
      for (let g = 0; g < 2; g++) { const nb = g ? t[4] : t[2], dl = g ? t[5] : t[3]; for (let b = 0; b < nb; b++) { const blk = data.slice(off, off + dl); off += dl; blocks.push(blk); ecs.push(rsEncode(blk, t[1])); } }
      const final = []; const maxD = Math.max(...blocks.map(b => b.length));
      for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.length) final.push(b[i]);
      for (let i = 0; i < t[1]; i++) for (const e of ecs) final.push(e[i]);
      const size = ver * 4 + 17;
      const M = Array.from({ length: size }, () => new Array(size).fill(null));
      const fn = Array.from({ length: size }, () => new Array(size).fill(false));
      const setF = (r, c, v) => { M[r][c] = v; fn[r][c] = true; };
      const finder = (r, c) => { for (let i = -1; i <= 7; i++) for (let j = -1; j <= 7; j++) { const rr = r + i, cc = c + j; if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue; const on = (i >= 0 && i <= 6 && (j === 0 || j === 6)) || (j >= 0 && j <= 6 && (i === 0 || i === 6)) || (i >= 2 && i <= 4 && j >= 2 && j <= 4); setF(rr, cc, on); } };
      finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
      for (let i = 8; i < size - 8; i++) { setF(6, i, i % 2 === 0); setF(i, 6, i % 2 === 0); }
      const al = ALIGN[ver];
      for (let ai = 0; ai < al.length; ai++) for (let aj = 0; aj < al.length; aj++) { const last = al.length - 1; if ((ai === 0 && aj === 0) || (ai === 0 && aj === last) || (ai === last && aj === 0)) continue; const r = al[ai], c = al[aj]; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) setF(r + i, c + j, Math.max(Math.abs(i), Math.abs(j)) !== 1); }
      // reserve format areas
      for (let i = 0; i < 9; i++) { if (!fn[8][i]) setF(8, i, false); if (!fn[i][8]) setF(i, 8, false); }
      for (let i = 0; i < 8; i++) { setF(8, size - 1 - i, false); setF(size - 1 - i, 8, false); }
      setF(size - 8, 8, true); // dark module
      if (ver >= 7) { const vb = versionBits(ver); for (let i = 0; i < 18; i++) { const b = (vb >> i) & 1, a = Math.floor(i / 3), c = i % 3 + size - 11; setF(a, c, !!b); setF(c, a, !!b); } }
      // place data
      const dbits = []; final.forEach(b => { for (let i = 7; i >= 0; i--) dbits.push((b >> i) & 1); });
      let idx = 0;
      for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
          const c = right - j, up = ((right + 1) & 2) === 0, r = up ? size - 1 - vert : vert;
          if (fn[r][c]) continue;
          M[r][c] = idx < dbits.length ? !!dbits[idx] : false; idx++;
        }
      }
      // choose mask
      let best = null;
      for (let mask = 0; mask < 8; mask++) {
        const T = M.map(r => r.slice());
        applyMask(T, fn, mask); drawFormat(T, mask, size);
        const p = penalty(T);
        if (!best || p < best.p) best = { p, T };
      }
      return best.T;
    }
    function versionBits(v) { let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25); return (v << 12) | rem; }
    const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0, (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0];
    function applyMask(T, fn, m) { for (let r = 0; r < T.length; r++) for (let c = 0; c < T.length; c++) if (!fn[r][c] && MASKS[m](r, c)) T[r][c] = !T[r][c]; }
    function drawFormat(T, mask, size) {
      const data = (0 << 3) | mask; // ECC M = 00
      let rem = data; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
      const bits = ((data << 10) | rem) ^ 0x5412;
      const g = i => ((bits >> i) & 1) === 1;
      for (let i = 0; i <= 5; i++) T[i][8] = g(i);
      T[7][8] = g(6); T[8][8] = g(7); T[8][7] = g(8);
      for (let i = 9; i < 15; i++) T[8][14 - i] = g(i);
      for (let i = 0; i < 8; i++) T[8][size - 1 - i] = g(i);
      for (let i = 8; i < 15; i++) T[size - 15 + i][8] = g(i);
      T[size - 8][8] = true;
    }
    function penalty(T) {
      const n = T.length; let p = 0;
      for (let r = 0; r < n; r++) for (const line of [T[r], T.map(x => x[r])]) {
        let run = 1; for (let i = 1; i < n; i++) { if (line[i] === line[i - 1]) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; }
        const s = line.map(v => v ? 1 : 0).join('');
        p += 40 * ((s.match(/10111010000/g) || []).length + (s.match(/00001011101/g) || []).length);
      }
      for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) { const v = T[r][c]; if (v === T[r + 1][c] && v === T[r][c + 1] && v === T[r + 1][c + 1]) p += 3; }
      const dark = T.flat().filter(Boolean).length; p += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
      return p;
    }
    function svg(text, px) {
      const M = encode(text), n = M.length, q = 4, s = n + 2 * q;
      let d = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (M[r][c]) d += `M${c + q} ${r + q}h1v1h-1z`;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${px || 160}" height="${px || 160}" shape-rendering="crispEdges"><rect width="${s}" height="${s}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
    }
    return { encode, svg };
  })();

  /* ------------------------------------------------------------------ */
  /* Ethiopian phone validation & calendar                               */
  /* ------------------------------------------------------------------ */
  function normalizeEtPhone(s) {
    const d = String(s || '').replace(/[^\d+]/g, '');
    let m = d.match(/^(?:\+?251|0)?([79]\d{8})$/);
    if (m) return '+251' + m[1];
    return null;
  }
  // Gregorian -> Ethiopian (Amete Mihret) via JDN
  function toEthiopian(date) {
    const y = date.getFullYear(), mo = date.getMonth() + 1, d = date.getDate();
    const a = Math.floor((14 - mo) / 12), yy = y + 4800 - a, mm = mo + 12 * a - 3;
    const jdn = d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
    const r = (jdn - 1723856) % 1461, n = r % 365 + 365 * Math.floor(r / 1460);
    const year = 4 * Math.floor((jdn - 1723856) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460);
    return { year, month: Math.floor(n / 30) + 1, day: n % 30 + 1 };
  }

  const STAGES = ['New Order', 'Design', 'Customer Approval', 'Material Planning', 'Cutting', 'Edge Banding', 'Drilling', 'Assembly', 'Finishing', 'Quality Inspection', 'Installation', 'Completed', 'Delivered'];
  const STAGE_ROLES = { 'Design': ['designer'], 'Customer Approval': ['sales', 'manager'], 'Material Planning': ['storekeeper', 'manager'], 'Cutting': ['cutter'], 'Edge Banding': ['cutter', 'carpenter'], 'Drilling': ['carpenter'], 'Assembly': ['assembler', 'carpenter'], 'Finishing': ['carpenter'], 'Quality Inspection': ['manager'], 'Installation': ['installer'], 'New Order': ['sales'], 'Completed': ['manager'], 'Delivered': ['sales', 'installer'] };
  const ROLES = ['owner', 'manager', 'designer', 'cutter', 'carpenter', 'assembler', 'storekeeper', 'sales', 'installer'];
  const PERMS = {
    owner: ['*'],
    manager: ['design', 'production', 'inventory', 'remnants', 'customers', 'reports', 'quotes', 'staff_view'],
    designer: ['design', 'remnants_view', 'inventory_view', 'customers_view'],
    cutter: ['production_own', 'remnants', 'cutting'],
    carpenter: ['production_own', 'remnants_view'],
    assembler: ['production_own'],
    storekeeper: ['inventory', 'remnants'],
    sales: ['customers', 'quotes', 'production_view', 'design_view'],
    installer: ['production_own', 'customers_view']
  };
  function can(role, perm) {
    const p = PERMS[role] || [];
    if (p.includes('*') || p.includes(perm)) return true;
    const base = perm.replace(/_(view|own)$/, '');
    if (perm.endsWith('_view') && p.includes(base)) return true;
    if (perm.endsWith('_own') && (p.includes(base) || p.includes(base + '_view'))) return true;
    return false;
  }

  /* License state machine (mirrors the server rule) */
  /** Parse a calendar date 'YYYY-MM-DD' strictly. Returns {y,m,d} or null for missing / invalid dates. */
  function parseDay(v) {
    if (typeof v !== 'string') return null;
    const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    return { y, m: mo, d };
  }
  function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); }
  const fmtDay = o => o.y + '-' + String(o.m).padStart(2, '0') + '-' + String(o.d).padStart(2, '0');
  const dayOf = dt => ({ y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() });
  const dayNum = o => Date.UTC(o.y, o.m - 1, o.d) / 864e5;
  /** Calendar-month addition with end-of-month rule: Jan 31 + 1 month = Feb 28/29, never Mar 3. */
  function addMonths(o, n) {
    const t = o.y * 12 + (o.m - 1) + n, y = Math.floor(t / 12), m = t % 12 + 1;
    return { y, m, d: Math.min(o.d, daysInMonth(y, m)) };
  }
  /** License state. A missing or invalid expiry date is never treated as active; suspension always wins. Expiry day is inclusive. */
  function licenseState(lic, now) {
    lic = lic || {}; now = now || new Date();
    if (lic.suspended) return 'Suspended';
    if (!lic.paidAt) return lic.paymentSubmitted ? 'Under Review' : 'Pending Payment';
    const exp = parseDay(lic.expiresAt);
    if (!exp) return 'Expired';
    const left = dayNum(exp) - dayNum(dayOf(now));
    if (left < 0) return 'Expired';
    if (left <= 7) return 'Expiring Soon';   // monthly plans: warn one week ahead
    return 'Active';
  }
  /** Monthly subscription renewal: extends from the later of today or the current (valid) expiry. Suspension is NOT lifted by paying. */
  function renewLicense(lic, months, now) {
    now = now || new Date();
    if (![1, 3, 6, 12].includes(months)) throw new Error('Invalid renewal period: ' + months);
    const today = dayOf(now), cur = parseDay(lic.expiresAt);
    const from = cur && dayNum(cur) >= dayNum(today) ? cur : today;
    return Object.assign({}, lic, { paidAt: now.getTime(), expiresAt: fmtDay(addMonths(from, months)), suspended: !!lic.suspended });
  }
  const PLANS = [{ months: 1, discountPct: 0 }, { months: 3, discountPct: 5 }, { months: 6, discountPct: 10 }, { months: 12, discountPct: 15 }];
  function planPrice(monthly, months) { const p = PLANS.find(x => x.months === months) || PLANS[0]; return Math.round(monthly * p.months * (1 - p.discountPct / 100)); }

  const api = {
    DEFAULT_RULES, MATERIAL_CODES, CATEGORIES, STAGES, STAGE_ROLES, ROLES, PERMS,
    categoryDefaults, generate, defaultLayout, layoutGeometry, hwOptions, hwPrice, HINGE_STYLES, HANDLE_TYPES, SLIDE_TYPES, panels, cutList, hardware, hingeCount, hingePositions, warnings, fitsSheet,
    optimize, instructions, optimize1D, matchRemnants, remnantStock, serial, colorCode,
    costing, productionMinutes, analyse, csv, dxfFromBoxes, dxfFromSheet, dxfPanels, defaultShape, shapeOutline, shapeInfo, cutPolygon, isShaped, triangleHeight, SHAPE_KINDS, CUT_TYPES, QR, normalizeEtPhone, toEthiopian, can, licenseState, renewLicense, addMonths, parseDay, PLANS, planPrice, nid
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GFS = api;
})(typeof window !== 'undefined' ? window : globalThis);
