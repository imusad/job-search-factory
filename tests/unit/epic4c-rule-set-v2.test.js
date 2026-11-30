// Resume rule set v2 (master Part 1.6, approved 28 Nov 2026): weave map keywords, flexible rows, narrow anchor,
// anti-sameness and one-page cut protections.
import '../helpers.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateAssets, validateKeywords, validateResume, validateFreshness, freshnessSources, similarity, resumeBullets, strategyRow } from '../../src/assets/validate.js';
import { cutLowestBullet } from '../../src/assets/publish.js';

const example = () => JSON.parse(fs.readFileSync(new URL('../../claude/assets.example.json', import.meta.url)));
const read = (rel) => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const jd = () => JSON.parse(read('data/jd/879f1f8b9bad.json')).full_description;

test('v2 §2: lone generic words are rejected and every phrase needs a tag', () => {
  const a = example();
  a.keywords.push({ term: 'roadmap', tag: 'must', status: 'used', ach: ['ACH-065'], where: 'Skills' });
  assert.match(validateKeywords(a).join(), /"roadmap" is a lone generic word/);
  const b = example(); delete b.keywords[0].tag;
  assert.match(validateKeywords(b).join(), /needs a tag: must, nice or responsibility/);
});

test('v2 §3e: a must-have phrase sits in at least two of Summary, Skills and the bullets', () => {
  const a = example();
  const k = a.keywords.find((x) => x.term === 'technical fluency');
  a.resume.summary = a.resume.summary.replace(', with the technical fluency to direct multi-agent AI', '');
  assert.match(validateKeywords(a, jd()).join(), /must-have "technical fluency" appears in only 1/);
  k.tag = 'nice';
  assert.ok(!/technical fluency/.test(validateKeywords(a, jd()).join()), 'a nice-to-have needs one place only');
});

test('v2 §3e: a bridge phrase never reaches the Summary, Skills or a fact bullet, only a G1 line', () => {
  const a = example();
  a.resume.skills[0].text += ' · Customer empathy';
  assert.match(validateKeywords(a, jd()).join(), /"customer empathy" is a bridge .* Summary or Skills/);
  const b = example();
  const bullet = b.resume.story_rows[1].bullets[4];
  bullet.text += ' with customer empathy';
  assert.match(validateKeywords(b, jd()).join(), /"customer empathy" is a bridge — only a G1 line/);
  Object.assign(bullet, { type: 'G1', flag: 'GEN' });
  assert.ok(!/customer empathy/.test(validateKeywords(b, jd()).join()), 'a G1 line may carry a bridge phrase');
});

test('v2 §3e: a gap lists at least 3 places searched and a real reason; used and bridge cite an ACH', () => {
  const a = example();
  const gap = a.keywords.find((x) => x.status === 'gap');
  gap.searched = ['ACH-011'];
  assert.match(validateKeywords(a).join(), /lists 1 places searched \(min 3\)/);
  gap.searched = ['ACH-011', 'ACH-044', 'ACH-998'];
  assert.match(validateKeywords(a).join(), /lists unknown ACH-998 as searched/);
  const b = example(); delete b.keywords.find((x) => x.status === 'used').ach;
  assert.match(validateKeywords(b).join(), /is used but cites no ACH/);
});

test('v2 §5: rows are named from the listing; the strategy row is found by meaning and keeps 3 bullets', () => {
  const a = example();
  a.resume.story_rows[1].label = 'Positioning and go-to-market';
  assert.equal(strategyRow(a.resume).label, 'Positioning and go-to-market');
  assert.deepEqual(validateResume(a.resume), []);
  a.resume.story_rows[1].bullets.length = 3;
  assert.ok(!/strategy row has/.test(validateResume(a.resume).join()), '3 strategy bullets are enough under v2');
  const thin = example(); thin.resume.story_rows[5].bullets.length = 1;
  assert.match(validateResume(thin.resume).join(), /has 1 bullet\(s\) \(min 2/);
  const many = example(); many.resume.story_rows.push({ label: 'Extra', bullets: many.resume.story_rows[0].bullets.slice(0, 2) });
  assert.match(validateResume(many.resume).join(), /7 labelled rows \(need 4–6/);
});

test('v2 §5.4: the mandatory anchors are checked on every resume', () => {
  const a = example();
  a.resume.kpis[1] = { figure: '50%', caption: 'Turnaround cut' };
  a.resume.story_rows[0].bullets[1].text = 'Email product I owned delivered **cumulative cost savings** to a UK biopharmaceutical company.';
  assert.match(validateResume(a.resume).join(), /missing the mandatory anchor: cumulative client cost savings/);
});

test('v2 §8: freshness rejects a resume that reuses the reference resume, and passes a fresh one', () => {
  const ref = read('experience/archive/reference-resume-2026-11-25.md').split('\n').filter((l) => /^- /.test(l)).map((l) => l.slice(2));
  const copy = example();
  copy.listing_id = 'copy-test';
  copy.resume.story_rows.forEach((row, i) => row.bullets.forEach((b, j) => { b.text = ref[(i * 5 + j) % ref.length]; }));
  const sources = freshnessSources({ outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jsf-out-')), listingId: 'copy-test' });
  assert.ok(sources.some((s) => s.name === 'the reference resume') && sources.some((s) => s.name === 'the example bundle'));
  assert.match(validateFreshness(copy.resume, sources).join(), /closely match the reference resume \(max 6\)/);
  const fresh = example();
  fresh.resume.story_rows.forEach((row, i) => row.bullets.forEach((b, j) => { b.text = `Distinct listing-specific outcome number ${i}-${j} for zero-day protection rollout with **${i}${j} rules**`; }));
  assert.deepEqual(validateFreshness(fresh.resume, sources), []);
  assert.ok(similarity('Raised accuracy ~67% to ~87%', 'Raised accuracy ~67% to ~87%.') > 0.95);
});

test('v2 §8: freshness skips the bundle being validated and reads earlier bundles in out/', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsf-out-'));
  const a = example();
  fs.mkdirSync(path.join(dir, 'x')); fs.writeFileSync(path.join(dir, 'x', 'assets.json'), JSON.stringify({ ...a, listing_id: 'earlier', company: 'Earlier Co' }));
  fs.mkdirSync(path.join(dir, 'y')); fs.writeFileSync(path.join(dir, 'y', 'assets.json'), JSON.stringify({ ...a, listing_id: 'self' }));
  const names = freshnessSources({ outDir: dir, listingId: 'self' }).map((s) => s.name);
  assert.ok(names.includes('the Earlier Co bundle'));
  assert.equal(names.filter((n) => n === 'the example bundle').length, 1, 'own listing skipped, example still compared');
  const errs = validateAssets({ ...a, listing_id: 'self' }, { jd: jd(), freshness: { outDir: dir } });
  assert.match(errs.join(), /closely match the Earlier Co bundle/);
});

test('v2 §9.3: the one-page cut never removes an anchor carrier or the last two-line strategy bullet', () => {
  const a = example();
  const r = a.resume;
  // make the revenue bullet the lowest priority and the only USD 4M+ carrier
  r.summary = r.summary.replace('the suite earned **USD 4M+** in licence revenue', 'the suite earned licence revenue');
  r.kpis[0] = { figure: '3', caption: 'Products in the suite' };
  for (const b of resumeBullets(r)) b.rank = 1;
  r.story_rows[0].bullets[0].rank = 99;
  const cut = cutLowestBullet(structuredClone(r), a.keywords);
  assert.ok(!/USD 4M\+/.test(cut.text), 'the sole anchor carrier is protected');
  const s = structuredClone(example().resume);
  for (const b of resumeBullets(s)) b.rank = 1;
  const strat = strategyRow(s);
  const long = strat.bullets.filter((b) => b.text.replace(/\*\*/g, '').length > 112);
  long.slice(1).forEach((b) => { b.text = 'Short strategy line with **one anchor**.'; });
  const only = long[0];
  only.rank = 99;
  const firstCut = cutLowestBullet(s, []);
  assert.notEqual(firstCut.text, only.text, 'the last two-line strategy bullet is protected');
  assert.ok(strategyRow(s).bullets.includes(only));
});

test('v2 written rules: master Part 1.6, ACH-100..105, style reference and routine prompt', () => {
  const m = read('experience/master.md');
  for (const needle of ['### 1.6 Resume rule set v2', '**§1 Parse the listing**', '**§3 Map each phrase to the master: weave first, gap last**', '3c Honesty test', '**§9 One-page fit (one pass, never a loop)**', 'always publishes']) assert.ok(m.includes(needle), `master has ${needle}`);
  for (const id of ['100', '101', '102', '103', '104', '105']) assert.match(m, new RegExp(`#### ACH-${id} \\|`));
  assert.ok(!/Default order and balance \(set 25 Nov 2026/.test(m), 'fixed 5/5/4/3/5/2 skeleton removed');
  const sr = read('experience/style-reference.md');
  assert.ok(!/## The reference text/.test(sr), 'reference resume text is no longer in the routine context');
  const p = read('claude/asset-generation.md');
  for (const needle of ['Part 1.6', 'weave map', 'Do not open `experience/archive/`', 'bridge', 'one pass', 'never reuse its sentences']) assert.ok(p.includes(needle), `routine prompt mentions ${needle}`);
});

test('v2 §5.3: the one-page cut never empties a row and keeps 2 bullets per row while a larger row can give one up', () => {
  const r = example().resume;
  for (const b of resumeBullets(r)) b.rank = 1;
  const led = r.story_rows[r.story_rows.length - 1];
  led.bullets.forEach((b) => { b.rank = 90; });
  const work = structuredClone(r);
  for (let i = 0; i < 30; i++) {
    if (resumeBullets(work).length <= 16) break; // the publisher's bullet floor
    cutLowestBullet(work, []);
    for (const row of work.story_rows) assert.ok(row.bullets.length >= 1, `row "${row.label}" was emptied`);
  }
  const small = structuredClone(r);
  const lastRow = small.story_rows[small.story_rows.length - 1];
  const sizeBefore = lastRow.bullets.length;
  cutLowestBullet(small, []);
  assert.equal(lastRow.bullets.length, sizeBefore, 'a 2-bullet row is not cut while a bigger row has room');
});
