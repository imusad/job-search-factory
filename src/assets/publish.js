// FR-4: publish a validated assets bundle → Drive sub-folder with 5 assets (+ resume PDF, selection log, answer pack),
// write folder link + timestamp to the Sheet (idempotency), send confirmation email.
import { validateAssets, resumeBullets, loadJdText, resumeText, hasTerm, ANCHORS, hasStrategyTwoLiner } from './validate.js';
import { resumeDoc, resumeAtsDoc, coverLetterDoc, linkedInDoc, simpleDoc, toBuffer } from './docx.js';
import { answerPackBlocks } from './answerPack.js';
import { ensureFolder, folderName, uploadDocxAsGoogleDoc, exportPdf, uploadPdf, pdfPageCount, trash, createDeck } from '../google/drive.js';
import { ensureRootFolder, ensureSheet, readRows, updateCells } from '../google/sheet.js';
import { sendEmail } from '../google/gmail.js';
import { confirmationEmail } from '../email/templates.js';
import { settings } from '../lib/config.js';
import { log } from '../lib/log.js';

/**
 * Content is cut before type or margins shrink: drop the lowest-priority bullet (highest rank). Never drop a bullet that
 * carries the only mention of a used keyword (R15), the only carrier of a mandatory anchor, or the last two-line strategy
 * bullet (rule set v2 §9.3).
 */
export function cutLowestBullet(resume, keywords = []) {
  const used = keywords.filter((k) => k.status === 'used').map((k) => k.term);
  const before = resumeText(resume);
  const anchors = ANCHORS.filter((a) => a.re.test(before));
  const twoLiner = hasStrategyTwoLiner(resume);
  const all = resume.story_rows.flatMap((row, ri) => row.bullets.map((b, bi) => ({ b, ri, bi })));
  const rowSize = (x) => resume.story_rows[x.ri].bullets.length;
  const safe = (x) => {
    if (rowSize(x) < 2) return false; // never empty a row: an empty table cell breaks the document
    const copy = structuredClone(resume);
    copy.story_rows[x.ri].bullets.splice(x.bi, 1);
    const hay = resumeText(copy);
    return used.every((t) => hasTerm(hay, t)) && anchors.every((a) => a.re.test(hay)) && (!twoLiner || hasStrategyTwoLiner(copy));
  };
  const pool = all.filter(safe);
  // rule set v2 §5.3: rows keep at least 2 bullets while any larger row can give one up
  const roomy = pool.filter((x) => rowSize(x) > 2);
  const from = roomy.length ? roomy : pool.length ? pool : all.filter((x) => rowSize(x) > 1).length ? all.filter((x) => rowSize(x) > 1) : all;
  const worst = from.reduce((w, x) => ((x.b.rank ?? 0) > (w.b.rank ?? 0) ? x : w), from[0]);
  resume.story_rows[worst.ri].bullets.splice(worst.bi, 1);
  return worst.b;
}

/**
 * Fit to one page using the clean copy (no highlights) — that copy becomes the PDF. The Google Doc left in the folder
 * is the review copy, with generated (R14 G1/G2) lines highlighted yellow for the owner to confirm (Part 1.1 step 3b).
 */
export async function buildOnePageResume(resume, name, folderId, keywords = []) {
  const floor = settings().assets.resume_bullets_floor ?? 16; // authoring minimum is 20, but one page wins over bullet count
  const pad = settings().assets.page_safety_lines ?? 3; // R8: one page WITH spare lines, not one page to the last pixel
  const cut = [];
  for (;;) {
    const clean = await uploadDocxAsGoogleDoc(await toBuffer(resumeDoc(resume, { review: false, padLines: pad })), `${name} (clean)`, folderId);
    const pdf = await exportPdf(clean.id);
    await trash(clean.id);
    const pages = pdfPageCount(pdf);
    if (pages <= 1 || resumeBullets(resume).length <= floor) {
      if (pages > 1) log.warn(`Resume is ${pages} pages at ${resumeBullets(resume).length} bullets (floor ${floor}) — publishing as-is for manual review`);
      const doc = await uploadDocxAsGoogleDoc(await toBuffer(resumeDoc(resume, { review: true })), name, folderId);
      return { doc, pdf, pages, cut };
    }
    cut.push(cutLowestBullet(resume, keywords));
  }
}

/**
 * R16 + R8: the ATS twin is a resume too, so it is also one page with the same safety margin. It starts from the already
 * fitted designed resume and, if its different layout needs it, drops further lowest-priority bullets from the TWIN ONLY
 * (never the sole carrier of a used keyword). The final, unpadded Doc is what gets uploaded and exported.
 */
export async function buildOnePageAts(resume, name, folderId, keywords = []) {
  const floor = settings().assets.resume_bullets_floor ?? 16;
  const pad = settings().assets.page_safety_lines ?? 3;
  const twin = structuredClone(resume);
  const cut = [];
  for (;;) {
    const probe = await uploadDocxAsGoogleDoc(await toBuffer(resumeAtsDoc(twin, { padLines: pad })), `${name} (probe)`, folderId);
    const pages = pdfPageCount(await exportPdf(probe.id));
    await trash(probe.id);
    if (pages <= 1) break;
    if (resumeBullets(twin).length <= floor) {
      log.warn(`ATS resume is ${pages} pages at ${resumeBullets(twin).length} bullets (floor ${floor}) — publishing as-is for manual review`);
      break;
    }
    cut.push(cutLowestBullet(twin, keywords));
  }
  const doc = await uploadDocxAsGoogleDoc(await toBuffer(resumeAtsDoc(twin)), name, folderId);
  const pdf = await exportPdf(doc.id);
  return { doc, pdf, pages: pdfPageCount(pdf), cut };
}

export function selectionLogBlocks(a, cut, atsCut = []) {
  return [
    { heading: `Selection Log — ${a.company}, ${a.title}`, lines: ['Columns: Bullet | Type | ACH ID | Requirement matched | Flag'] },
    { heading: 'Bullets used', lines: resumeBullets(a.resume).map((b, i) => `${i + 1}. ${b.text.replace(/\*\*/g, '')} | ${b.type} | ${(b.ach || []).join(', ')} | ${b.requirement || '—'} | ${b.flag || 'USE'}`) },
    ...(a.keywords?.length ? [{ heading: `Keyword coverage (R15): ${a.keywords.filter((k) => k.status === 'used').length} of ${a.keywords.length} listing terms used, ${a.keywords.filter((k) => k.status === 'bridge').length} bridged, ${a.keywords.filter((k) => k.status === 'gap').length} gaps`, lines: ['Term | Status (tag, ACH) | Where used / bridge or gap reason', ...a.keywords.map((k) => `${k.term} | ${k.status}${k.tag ? ` (${k.tag}${k.ach ? `, ${[].concat(k.ach).join(', ')}` : ''})` : ''} | ${k.status === 'used' ? k.where : k.reason}`)] }] : []),
    ...(atsCut.length ? [{ heading: 'Cut from the ATS twin only, for its one-page fit (lowest priority first)', lines: atsCut.map((b) => `${b.text.replace(/\*\*/g, '')} | ${(b.ach || []).join(', ')}`) }] : []),
    ...(cut.length ? [{ heading: 'Cut for one-page fit (lowest priority first)', lines: cut.map((b) => `${b.text.replace(/\*\*/g, '')} | ${(b.ach || []).join(', ')}`) }] : []),
    ...(a.cover_letter?.sources?.length ? [{ heading: 'Cover letter — claim sources', lines: a.cover_letter.sources.map(String) }] : []),
    { heading: 'Open items', lines: (a.open_items || ['None recorded']).map(String) },
  ];
}

/** @param freshness false only for the live test that republishes the approved example (itself the source of the sameness check). */
export async function publishAssets(a, { email = true, freshness = {} } = {}) {
  const errors = validateAssets(a, { jd: loadJdText(a), freshness });
  if (errors.length) throw new Error(`Assets failed validation:\n- ${errors.join('\n- ')}`);

  const sheetId = await ensureSheet();
  const rows = await readRows(sheetId);
  const row = rows.find((r) => String(r.obj.id) === String(a.listing_id));
  if (!row) throw new Error(`Listing ${a.listing_id} not in Sheet`);
  if (row.obj.approval !== 'Approved') throw new Error(`Listing ${a.listing_id} is not Approved — refusing to generate`);
  if (row.obj.assets_generated) { log.info(`Listing ${a.listing_id} already has assets (${row.obj.assets_generated}) — skipping`); return { skipped: true }; }

  const root = await ensureRootFolder();
  const apps = await ensureFolder(settings().sheet.applications_folder_name, root);
  const folder = await ensureFolder(folderName(a.company, a.title, row.obj.first_seen_date || new Date().toISOString().slice(0, 10)), apps.id);
  const h = { name: a.resume.name, headline: a.resume.headline, contact: a.resume.contact };

  const resume = await buildOnePageResume(a.resume, `Resume — ${a.company}`, folder.id, a.keywords);
  const pdf = await uploadPdf(resume.pdf, `Resume — ${a.company}.pdf`, folder.id);
  // R16: ATS-safe twin of the resume (single column, no tables), built from the same, already-cut content.
  const ats = await buildOnePageAts(a.resume, `Resume (ATS) — ${a.company}`, folder.id, a.keywords);
  const atsDoc = ats.doc;
  const atsPdf = await uploadPdf(ats.pdf, `Resume (ATS) — ${a.company}.pdf`, folder.id);
  const atsPages = ats.pages;
  const cover = await uploadDocxAsGoogleDoc(await toBuffer(coverLetterDoc(a.cover_letter, h)), `Cover letter — ${a.company}`, folder.id);
  const li = await uploadDocxAsGoogleDoc(await toBuffer(linkedInDoc(a.linkedin_message, a.linkedin_target, settings().assets.linkedin_max_chars)), `LinkedIn message — ${a.company}`, folder.id);
  const ci = a.company_info;
  const info = await uploadDocxAsGoogleDoc(await toBuffer(simpleDoc(`${a.company} — company information`, [
    { heading: 'Company overview', lines: [ci.overview] }, { heading: 'Product portfolio', lines: [].concat(ci.products) },
    { heading: 'Market position', lines: [ci.market_position] }, { heading: 'Recent developments', lines: [].concat(ci.recent_developments) },
    { heading: "Relevance to Iman's experience", lines: [].concat(ci.relevance) }, { heading: 'Sources', lines: ci.sources },
  ])), `Company info — ${a.company}`, folder.id);
  const deckMeta = { name: a.resume.name, role: a.title, company: a.company, contact: a.resume.contact, date: new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) };
  const deck = await createDeck(`Case study — ${a.company}`, a.deck, folder.id, deckMeta);
  const log_ = await uploadDocxAsGoogleDoc(await toBuffer(simpleDoc('Selection Log', selectionLogBlocks(a, resume.cut, ats.cut))), `Selection Log — ${a.company}`, folder.id);
  const listing = { title: a.title, employer: a.company, application_url: row.obj.application_url, hiring_location: row.obj.hiring_location, ats_platform: row.obj.ats_platform };
  const pack = await uploadDocxAsGoogleDoc(await toBuffer(simpleDoc('ATS answer pack', answerPackBlocks(listing))), `Answer pack — ${a.company}`, folder.id);

  const stamp = new Date().toISOString();
  await updateCells(sheetId, row.rowNumber, { assets_generated: stamp, assets_folder: folder.webViewLink }, 'assets');
  const result = { folder: folder.webViewLink, assets: { resume: resume.doc.webViewLink, resume_pdf: pdf.webViewLink, resume_ats: atsDoc.webViewLink, resume_ats_pdf: atsPdf.webViewLink, cover_letter: cover.webViewLink, linkedin: li.webViewLink, company_info: info.webViewLink, deck: deck.webViewLink, selection_log: log_.webViewLink, answer_pack: pack.webViewLink }, resume_pages: resume.pages, ats_pages: atsPages, bullets_cut: resume.cut.length, ats_bullets_cut: ats.cut.length, asset_count: 5 };
  if (email) await sendEmail(confirmationEmail({ company: a.company, title: a.title, count: 5, folder: folder.webViewLink, pages: resume.pages }));
  return result;
}
