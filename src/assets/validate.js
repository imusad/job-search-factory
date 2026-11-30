// Deterministic guardrails for Claude-generated assets. Publishing refuses anything that fails here.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, settings, p } from '../lib/config.js';
import { matchesTerm, firstMatch } from '../lib/match.js';

export const SUPERLATIVES = ['amazing', 'incredible', 'awesome', 'fantastic', 'outstanding', 'exceptional', 'phenomenal', 'revolutionary', 'world-class', 'best-in-class', 'brilliant', 'stellar', 'unparalleled', 'impressive', 'huge fan', 'admire', 'passionate'];
export const ASKS = ['referral', 'refer me', 'refer', 'open role', 'open position', 'any openings', 'job opening', 'hiring manager', 'quick call', 'hop on a call', 'coffee', 'minutes of your time', 'your time', 'chat sometime', 'set up a call', 'apply', 'applied', 'resume', 'cv'];
// Stock phrases that make a note read as a template (owner feedback, 25 Nov 2026: "generic and pathetic").
export const GENERIC_NOTE = ['glad to connect', 'keen to connect', 'happy to connect', "let's connect", 'lets connect', 'expand my network', 'grow my network', 'i came across', 'came across your', 'reaching out', 'problem space', 'synergy', 'pick your brain', 'your profile', 'great work', 'similar interests', 'like-minded', 'i am writing', 'hope this finds you', 'close to mine'];
// Cover-letter clichés (owner feedback: it must read like a letter, not a list of resume points).
export const LETTER_CLICHES = ['i am writing to express', 'i am excited to apply', 'perfect fit', 'ideal candidate', 'dream job', 'team player', 'hit the ground running', 'proven track record', 'passionate about', 'i believe i would be'];

let achIds;
const knownAch = () => (achIds ??= new Set(fs.readFileSync(p('experience/master.md'), 'utf8').match(/ACH-\d{3}/g)));
const forbidden = () => readJson('config/forbidden_terms.json').terms;

export function r5Violations(text) { return forbidden().filter((t) => matchesTerm(text, t)); }

export const resumeBullets = (r) => (r.story_rows || []).flatMap((row) => row.bullets || []);
const allText = (o) => JSON.stringify(o);
const plain = (s) => String(s || '').replace(/\*\*/g, '');
const words = (s) => plain(s).split(/\s+/).filter(Boolean);
const tokens = (s) => new Set(plain(s).toLowerCase().match(/[a-z0-9~$%.+-]+/g)?.filter((t) => t.length > 2) || []);
const jaccard = (a, b) => { const x = tokens(a); const y = tokens(b); const i = [...x].filter((t) => y.has(t)).length; return i / (x.size + y.size - i || 1); };
const sentences = (s) => plain(s).split(/(?<=[.!?])\s+/).filter((x) => x.split(/\s+/).length >= 6);

/** LinkedIn note: ≤300 chars, no asks, no flattery, no stock phrases; must name something specific about the company. */
export function validateLinkedIn(msg, ctx = {}, cfg = settings().assets) {
  const e = [];
  if (!msg || typeof msg !== 'string') return ['linkedin_message missing'];
  if (msg.length > cfg.linkedin_max_chars) e.push(`LinkedIn message is ${msg.length} chars (max ${cfg.linkedin_max_chars})`);
  const sup = firstMatch(msg, SUPERLATIVES); if (sup) e.push(`LinkedIn message contains superlative/flattery: "${sup}"`);
  const ask = firstMatch(msg, ASKS); if (ask) e.push(`LinkedIn message contains a request for referral/role/time: "${ask}"`);
  const gen = GENERIC_NOTE.find((g) => msg.toLowerCase().includes(g)); if (gen) e.push(`LinkedIn message uses a stock phrase: "${gen}" — say something specific instead`);
  if (!/\d/.test(msg)) e.push('LinkedIn message needs one concrete detail (a number, date or named release), not a general statement');
  const anchors = [ctx.company, ...(ctx.products || [])].filter(Boolean).map((s) => String(s).toLowerCase().split(/[,(—–-]/)[0].trim()).filter((s) => s.length > 2);
  if (anchors.length && !anchors.some((a) => msg.toLowerCase().includes(a))) e.push('LinkedIn message must reference the company or one of its products specifically');
  return e;
}

/** Deck: cover + 4–6 storyline slides (exec summary first, exactly 5 lines) + close; action titles; peer, not recruiter. */
export function validateDeck(deck, cfg = settings().assets) {
  const e = [];
  const slides = deck?.slides || [];
  const n = slides.length;
  if (n < cfg.deck_slides_min || n > cfg.deck_slides_max) e.push(`deck has ${n} slides (need ${cfg.deck_slides_min}–${cfg.deck_slides_max} storyline slides between the cover and the close)`);
  if (n && slides[0].lines?.length !== cfg.deck_hook_lines) e.push(`slide 1 (executive summary) must have exactly ${cfg.deck_hook_lines} summary lines (has ${slides[0].lines?.length || 0})`);
  if (!deck?.cover?.title || !deck?.cover?.subtitle) e.push('deck needs a cover {title, subtitle}');
  if (!deck?.close?.title || !deck?.close?.lines?.length) e.push('deck needs a closing slide {title, lines}');
  slides.forEach((s, i) => {
    const w = words(s.title).length;
    if (w < 6 || w > 18) e.push(`slide ${i + 1} title must be an action title: one full-sentence takeaway of 6–18 words (has ${w})`);
    if (i > 0 && !s.section) e.push(`slide ${i + 1} needs a section tag for the tracker (e.g. Situation, Complication, Resolution)`);
    if (i > 0 && ((s.lines || []).length < 2 || s.lines.length > 5)) e.push(`slide ${i + 1} needs 2–5 body lines`);
    (s.lines || []).forEach((l, k) => { if (words(l).length > 26) e.push(`slide ${i + 1} line ${k + 1} is ${words(l).length} words (max 26)`); });
  });
  if (/\b(recruiter|talent acquisition|hiring team)\b/i.test(allText(deck))) e.push('deck must be addressed to a product peer, not recruiting');
  return e;
}

// Rule set v2 §5.4: on every resume regardless of the listing (reworded per listing, never removed).
export const ANCHORS = [
  { name: 'suite licence revenue USD 4M+ (ACH-064)', re: /usd\s*4m\+/i },
  { name: 'cumulative client cost savings ~USD 598K (ACH-069)', re: /598k/i },
  { name: 'production LLM products (ACH-001)', re: /\bllm\b/i },
  { name: 'AI evaluation (ACH-002)', re: /evaluation|accuracy/i },
  { name: 'explainability (ACH-003)', re: /explainab/i },
];
// v2 §5.2: rows are named from the listing, so the strategy (mandate) row is found by meaning, not by a fixed label.
export const STRATEGY_ROW = /strateg|positioning|go-to-market|roadmap|vision|mandate/i;
export const strategyRow = (r) => (r.story_rows || []).filter((row) => STRATEGY_ROW.test(row.label || ''))
  .reduce((best, row) => (!best || (row.bullets || []).length > best.bullets.length ? row : best), null);
export const hasStrategyTwoLiner = (r, cfg = settings().assets) => !!strategyRow(r)?.bullets.some((b) => plain(b.text).length > cfg.resume_bullet_max_chars);

export function validateResume(r, cfg = settings().assets) {
  const e = [];
  const bullets = resumeBullets(r);
  if (bullets.length < cfg.resume_bullets_min || bullets.length > cfg.resume_bullets_max) e.push(`resume has ${bullets.length} bullets (need ${cfg.resume_bullets_min}–${cfg.resume_bullets_max})`);
  bullets.forEach((b, i) => {
    if (!b.ach?.length) e.push(`bullet ${i + 1} has no ACH source (source governance)`);
    for (const id of b.ach || []) if (!knownAch().has(id)) e.push(`bullet ${i + 1} cites unknown ${id}`);
    if (!['Fact', 'G1', 'G2'].includes(b.type)) e.push(`bullet ${i + 1} type must be Fact, G1 or G2`);
    if (/\bresponsible for\b|\bhelped to\b/i.test(b.text)) e.push(`bullet ${i + 1} uses banned phrasing (R9)`);
    if ((b.text.match(/\*\*/g) || []).length > 2) e.push(`bullet ${i + 1} has more than one bold anchor (R9)`);
    if (plain(b.text).length > cfg.resume_bullet_hard_max_chars) e.push(`bullet ${i + 1} is ${plain(b.text).length} chars — over two lines (max ${cfg.resume_bullet_hard_max_chars}, R9)`);
  });
  // R9 (revised 25 Nov 2026): most bullets one line; up to a quarter may run to two lines where they carry product thinking
  const long = bullets.filter((b) => plain(b.text).length > cfg.resume_bullet_max_chars);
  if (long.length > Math.ceil(bullets.length / 4)) e.push(`${long.length} bullets run to two lines (max ${Math.ceil(bullets.length / 4)}, about a quarter — R9)`);
  // R11 / rule set v2 §5.3: rows follow the listing's story, each 2–5 bullets; the strategy row keeps the product thinking
  const rows = r.story_rows || [];
  for (const row of rows) {
    const n = (row.bullets || []).length;
    if (n > cfg.story_row_bullets_max) e.push(`row "${row.label}" has ${n} bullets (max ${cfg.story_row_bullets_max}, R11) — tailor by rewording, not by piling bullets into one row`);
    if (n < cfg.story_row_bullets_min) e.push(`row "${row.label}" has ${n} bullet(s) (min ${cfg.story_row_bullets_min}, R11) — merge it into a neighbouring row`);
  }
  const strategy = strategyRow(r);
  if (!strategy) e.push('story spine is missing the strategy row (R11) — name it from the listing (strategy, positioning, roadmap, go-to-market); it carries the product thinking');
  else if (strategy.bullets.length < cfg.strategy_row_bullets_min) e.push(`strategy row has ${strategy.bullets.length} bullets (min ${cfg.strategy_row_bullets_min}, R11) — never collapse it to make space`);
  else if (!hasStrategyTwoLiner(r, cfg)) e.push('strategy row needs at least one two-line bullet that states the bet, the before-and-after or who benefits (R9)');
  const text = resumeText(r);
  for (const a of ANCHORS) if (!a.re.test(text)) e.push(`resume is missing the mandatory anchor: ${a.name} (rule set v2 §5.4)`);
  // 10.9: no bullet-opening verb more than twice
  const openers = {}; for (const b of bullets) { const v = plain(b.text).split(/\s+/)[0].toLowerCase(); openers[v] = (openers[v] || 0) + 1; }
  for (const [v, c] of Object.entries(openers)) if (c > 2) e.push(`"${v}" opens ${c} bullets (max 2, Part 10.9)`);
  const gen = bullets.filter((b) => b.type !== 'Fact').length;
  if (gen > Math.ceil(bullets.length / 4)) e.push(`${gen} generated bullets exceeds R14 limit (≤ a quarter)`);
  if ((r.kpis || []).length !== 4) e.push('impact strip must have exactly 4 KPI tiles (R11)');
  if (rows.length < 4 || rows.length > cfg.story_rows_max) e.push(`story spine has ${rows.length} labelled rows (need 4–${cfg.story_rows_max}, R11)`);
  for (const x of r.earlier || []) if (typeof x === 'object' && !/\|\s*\d{4}/.test(x.lead || '')) e.push(`earlier role "${x.lead}" must read "Title | Company | Years" (R7)`);
  if (/\b(19|20)\d{2}\b/.test(r.education || '')) e.push('education carries no years (R7)');
  return e;
}

/** Cover letter (R13 as revised 25 Nov 2026): prose paragraphs like a real letter; not a restatement of resume bullets. */
export function validateCoverLetter(c, resume, cfg = settings().assets) {
  const e = [];
  if (!c?.greeting) e.push('cover letter needs a greeting (e.g. "Dear <Company> Product team,")');
  const paras = c?.paragraphs || [];
  if (paras.length < cfg.cover_letter_paragraphs_min || paras.length > cfg.cover_letter_paragraphs_max) e.push(`cover letter has ${paras.length} paragraphs (need ${cfg.cover_letter_paragraphs_min}–${cfg.cover_letter_paragraphs_max} prose paragraphs)`);
  const n = paras.reduce((t, x) => t + words(x).length, 0);
  if (n < cfg.cover_letter_words_min || n > cfg.cover_letter_words_max) e.push(`cover letter is ${n} words (target ${cfg.cover_letter_words_min}–${cfg.cover_letter_words_max})`);
  paras.forEach((x, i) => {
    if (/^\s*([•\-*]|\d+\.)\s/m.test(x)) e.push(`cover letter paragraph ${i + 1} contains a list — write prose`);
    if (sentences(x).length < 2) e.push(`cover letter paragraph ${i + 1} is not a paragraph (needs at least 2 full sentences)`);
  });
  const all = paras.join(' ').toLowerCase();
  const cl = LETTER_CLICHES.find((k) => all.includes(k)); if (cl) e.push(`cover letter uses a cliché: "${cl}"`);
  const bullets = resume ? [...resumeBullets(resume), ...(resume.prior_role?.bullets || [])].map((b) => (typeof b === 'string' ? b : b.text)) : [];
  for (const s of paras.flatMap(sentences)) {
    const hit = bullets.find((b) => jaccard(s, b) >= 0.6);
    if (hit) e.push(`cover letter sentence repeats a resume bullet — tell the story behind it instead: "${s.slice(0, 70)}…"`);
  }
  return e;
}

export function validateInfoSheet(s) {
  const need = ['overview', 'products', 'market_position', 'recent_developments', 'relevance'];
  const e = need.filter((k) => !s?.[k]).map((k) => `company info section missing: ${k}`);
  if (!s?.sources?.length) e.push('company info must list public sources');
  return e;
}

/** Every visible resume string in one lowercase blob (what an ATS reads): headline, summary, tiles, skills, rows, roles. */
export function resumeText(r = {}) {
  const parts = [r.headline, r.summary, ...(r.kpis || []).map((k) => `${k.figure} ${k.caption}`),
    ...(r.skills || []).map((s) => `${s.label} ${s.text}`), r.role_line?.title, r.role_line?.context,
    ...(r.story_rows || []).flatMap((row) => [row.label, ...(row.bullets || []).map((b) => b.text)]),
    r.prior_role?.title, r.prior_role?.label, ...(r.prior_role?.bullets || []).map((b) => b.text),
    ...(r.earlier || []).map((e) => (typeof e === 'string' ? e : `${e.lead} ${e.text}`)), r.education];
  return plain(parts.filter(Boolean).join(' \n ')).toLowerCase();
}
/** Whole-phrase, case-insensitive match; never inside another word (an ATS matches phrases, not fragments). */
export const hasTerm = (hay, term) => new RegExp(`(?<![a-z0-9])${String(term).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(hay);

// Rule set v2 §2a: extract the listing's phrases, not lone generic words.
export const GENERIC_TERMS = ['strategy', 'roadmap', 'testing', 'leadership', 'workflow', 'workflows', 'software', 'market', 'data', 'product', 'products', 'technology', 'team', 'business', 'experience', 'management', 'tools', 'platform', 'solutions', 'communication', 'delivery', 'execution', 'innovation', 'growth'];
const TAGS = ['must', 'nice', 'responsibility'];
const STATUSES = ['used', 'bridge', 'gap'];

/** Resume text split into the placement zones of rule set v2 §3e: Summary (with headline), Skills, and the body. */
function zonesOf(r = {}, { dropGenerated = false } = {}) {
  const bodyRows = (r.story_rows || []).map((row) => ({ ...row, bullets: (row.bullets || []).filter((b) => !(dropGenerated && (b.type === 'G1' || b.type === 'G2'))) }));
  return {
    summary: plain([r.headline, r.summary].filter(Boolean).join(' \n ')).toLowerCase(),
    skills: plain((r.skills || []).map((s) => `${s.label} ${s.text}`).join(' \n ')).toLowerCase(),
    body: resumeText({ ...r, headline: undefined, summary: undefined, skills: [], story_rows: bodyRows }),
  };
}
const listOf = (x) => (Array.isArray(x) ? x : String(x || '').split(/[,;]\s*/)).map((s) => String(s).trim()).filter(Boolean);

/**
 * R15 + rule set v2 §2–3 (28 Nov 2026): every phrase in the listing is accounted for, and the list doubles as the weave map.
 * keywords = [{term, tag:'must'|'nice'|'responsibility', status:'used'|'bridge'|'gap', ach, where | reason, searched}].
 *  used   (adjacency 2–3) → the listing's exact wording is on the resume; must = in ≥2 of Summary/Skills/body.
 *  bridge (adjacency 1)   → only a G1 line may carry it, never Summary or Skills; record the ACH and why it is not claimed.
 *  gap    (adjacency 0)   → never on the resume; record ≥3 places searched and a real reason.
 */
export function validateKeywords(a, jdText, cfg = settings().assets) {
  const e = [];
  const kws = a?.keywords;
  if (!Array.isArray(kws) || !kws.length) return ['keywords missing: list every phrase from the listing as used, bridge or gap (R15)'];
  if (kws.length < cfg.keywords_min) e.push(`keywords has ${kws.length} terms (min ${cfg.keywords_min}, R15) — extract every skill, method, domain, responsibility and qualification phrase from the listing`);
  const r = a.resume || {};
  const hay = resumeText(r);
  const z = zonesOf(r);
  const zFacts = zonesOf(r, { dropGenerated: true });
  const jd = jdText ? plain(jdText).toLowerCase() : null;
  const seen = new Set();
  for (const k of kws) {
    const term = String(k?.term || '').trim();
    if (!term) { e.push('keyword entry without a term'); continue; }
    if (seen.has(term.toLowerCase())) e.push(`keyword "${term}" is listed twice`);
    seen.add(term.toLowerCase());
    if (!STATUSES.includes(k.status)) { e.push(`keyword "${term}" status must be used, bridge or gap`); continue; }
    if (!TAGS.includes(k.tag)) e.push(`keyword "${term}" needs a tag: must, nice or responsibility (rule set v2 §2c)`);
    if (GENERIC_TERMS.includes(term.toLowerCase())) e.push(`keyword "${term}" is a lone generic word — extract the listing's phrase instead (e.g. "roadmap ownership", not "roadmap")`);
    if (jd && !hasTerm(jd, term)) e.push(`keyword "${term}" is not in the listing — list the listing's own words only`);
    const onPage = hasTerm(hay, term);
    if (k.status === 'used') {
      if (!onPage) e.push(`keyword "${term}" is marked used but its exact wording is not on the resume (ATS matches phrases)`);
      if (!String(k.where || '').trim()) e.push(`keyword "${term}" is used but has no "where" (Summary, Skills, bullet)`);
      if (!listOf(k.ach).length) e.push(`keyword "${term}" is used but cites no ACH (weave map, rule set v2 §3f)`);
      const zones = ['summary', 'skills', 'body'].filter((n) => hasTerm(z[n], term)).length;
      if (onPage && k.tag === 'must' && zones < 2) e.push(`must-have "${term}" appears in only ${zones} of Summary, Skills and the bullets (need 2, rule set v2 §3e)`);
    }
    if (k.status === 'bridge') {
      if (hasTerm(z.summary, term) || hasTerm(z.skills, term)) e.push(`keyword "${term}" is a bridge (adjacent evidence only) so it may not appear in the Summary or Skills (rule set v2 §3e)`);
      if (hasTerm(zFacts.body, term)) e.push(`keyword "${term}" is a bridge — only a G1 line may carry it, not a fact bullet (R14)`);
      if (!listOf(k.ach).length) e.push(`keyword "${term}" is a bridge but cites no ACH`);
      if (String(k.reason || '').trim().length < cfg.keyword_gap_reason_min) e.push(`keyword "${term}" is a bridge but has no reason saying what transfers and what is not claimed`);
    }
    if (k.status === 'gap') {
      if (String(k.reason || '').trim().length < cfg.keyword_gap_reason_min) e.push(`keyword "${term}" is a gap but has no reason (R12)`);
      if (listOf(k.searched).length < cfg.keyword_gap_searched_min) e.push(`keyword "${term}" is a gap but lists ${listOf(k.searched).length} places searched (min ${cfg.keyword_gap_searched_min}) — weave first, gap last (rule set v2 §3e)`);
      for (const id of listOf(k.searched).filter((s) => /^ACH-\d{3}$/.test(s))) if (!knownAch().has(id)) e.push(`keyword "${term}" lists unknown ${id} as searched`);
      if (onPage) e.push(`keyword "${term}" is marked gap but appears on the resume — if the evidence supports it mark it used, otherwise remove it (R1, R15)`);
    }
  }
  return e;
}

// --- Anti-sameness (rule set v2 §8): a new resume must not reuse the wording of the reference resume or earlier bundles ---
function levenshtein(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const norm = (s) => plain(s).toLowerCase().replace(/[^a-z0-9%$+~ ]+/g, ' ').replace(/\s+/g, ' ').trim();
export const similarity = (a, b) => { const x = norm(a); const y = norm(b); const m = Math.max(x.length, y.length); return m ? 1 - levenshtein(x, y) / m : 1; };

/** Comparison sets: the archived reference resume, the example bundle and every other bundle under out/. */
export function freshnessSources({ outDir = p('out'), listingId } = {}) {
  const sources = [];
  try {
    const ref = fs.readFileSync(p('experience/archive/reference-resume-2026-11-25.md'), 'utf8');
    sources.push({ name: 'the reference resume', bullets: ref.split('\n').filter((l) => /^- /.test(l)).map((l) => l.slice(2)) });
  } catch { /* no archive, nothing to compare */ }
  const bundles = [p('claude/assets.example.json')];
  try { for (const d of fs.readdirSync(outDir)) bundles.push(path.join(outDir, d, 'assets.json')); } catch { /* no out/ yet */ }
  for (const f of bundles) {
    try {
      const b = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!b?.resume || String(b.listing_id) === String(listingId)) continue;
      sources.push({ name: f.endsWith('assets.example.json') ? 'the example bundle' : `the ${b.company || b.listing_id} bundle`, bullets: resumeBullets(b.resume).map((x) => x.text) });
    } catch { /* unreadable bundle: skip */ }
  }
  return sources;
}

export function validateFreshness(r, sources, cfg = settings().assets) {
  const mine = resumeBullets(r).map((b) => b.text);
  const e = [];
  for (const s of sources) {
    const close = mine.filter((b) => s.bullets.some((x) => jaccard(b, x) >= 0.3 && similarity(b, x) > cfg.freshness_similarity));
    if (close.length > cfg.freshness_max_matches) e.push(`${close.length} bullets closely match ${s.name} (max ${cfg.freshness_max_matches}) — write fresh bullets from this listing's weave map instead of reusing earlier wording (rule set v2 §8)`);
  }
  return e;
}

/** Listing text for the keyword check: out/<id>/listing.json beside the bundle, else the stored JD (data/jd/<id>.json). */
export function loadJdText(a, bundlePath) {
  const files = [bundlePath && path.join(path.dirname(bundlePath), 'listing.json'), p(`data/jd/${a?.listing_id}.json`)].filter(Boolean);
  for (const f of files) {
    try {
      const t = JSON.parse(fs.readFileSync(f, 'utf8')).full_description;
      if (t) return String(t).replace(/&#0*43;|&plus;/g, '+').replace(/&#0*38;|&amp;/g, '&').replace(/&#0*39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
    } catch { /* try the next source */ }
  }
  return null;
}

/** @param freshness when given ({outDir?}), also run the anti-sameness check against the reference, the example and out/ bundles. */
export function validateAssets(a, { jd, freshness } = {}) {
  const errors = [
    ...validateResume(a.resume || {}),
    ...(freshness ? validateFreshness(a.resume || {}, freshnessSources({ ...freshness, listingId: a.listing_id })) : []),
    ...validateKeywords(a, jd),
    ...validateCoverLetter(a.cover_letter, a.resume),
    ...validateLinkedIn(a.linkedin_message, { company: a.company, products: a.company_info?.products }),
    ...validateInfoSheet(a.company_info),
    ...validateDeck(a.deck),
  ];
  const r5 = r5Violations(allText(a));
  if (r5.length) errors.push(`R5 violation — forbidden client names/codes: ${r5.join(', ')}`);
  for (const k of ['listing_id', 'company', 'title']) if (!a[k]) errors.push(`missing ${k}`);
  return errors;
}
