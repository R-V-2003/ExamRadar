const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  ensureStoreInitialized,
  getAllExams,
  upsertExamKnowledge,
  getKnowledgeLogs,
} = require('../server/services/knowledgeStore');
const { matchExamsForProfile } = require('../server/services/eligibilityMatcher');
const { parseRssItems, parseApplyEndDate, runDailyDiscovery } = require('../server/services/discoveryCrawler');
const { createApp } = require('../server/index');

function makeTempStore() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'examradar-test-'));
}

test('Knowledge Store seeds 18 exams and skips identical duplicates via content hash', () => {
  const storeDir = makeTempStore();
  try {
    ensureStoreInitialized(storeDir);
    const exams = getAllExams(storeDir);
    assert.ok(exams.length >= 18);

    const existing = exams.find(e => e.id === 'isro-icrb-scientist-cs');
    assert.ok(existing);

    // Re-inserting identical data must return skipped (zero duplicate writes)
    const sameRes = upsertExamKnowledge(
      { id: existing.id, title: existing.title, organization: existing.organization },
      { storeDir }
    );
    assert.equal(sameRes.status, 'skipped');

    // Extending applyEnd deadline must update ONLY timeline while preserving syllabus
    const updateRes = upsertExamKnowledge(
      {
        id: 'isro-icrb-scientist-cs',
        title: existing.title,
        organization: existing.organization,
        timeline: { ...existing.timeline, applyEnd: '2026-12-30', status: 'open' },
      },
      { storeDir }
    );
    assert.equal(updateRes.status, 'updated');
    assert.ok(updateRes.changedFields.includes('timeline'));
    assert.ok(updateRes.exam.syllabus.subjects.length >= 2);
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('Eligibility Matcher filters degree/branch/age accurately with category relaxation', () => {
  const storeDir = makeTempStore();
  try {
    const exams = getAllExams(storeDir);
    const btechCs = matchExamsForProfile(exams, { degree: 'btech', branch: 'cs', age: 23, category: 'gen', percentage: 72 });
    const csIds = btechCs.map(e => e.id);

    assert.ok(csIds.includes('isro-icrb-scientist-cs'));
    assert.ok(csIds.includes('nic-scientist-b'));
    assert.ok(csIds.includes('ssc-cgl'));
    assert.ok(!csIds.includes('ssc-je')); // Civil/ME/EE only

    // 12th pass cannot take Graduate exams (SSC CGL)
    const twelfth = matchExamsForProfile(exams, { degree: '12th', branch: 'all', age: 20, category: 'gen' });
    const tIds = twelfth.map(e => e.id);
    assert.ok(tIds.includes('ssc-chsl'));
    assert.ok(!tIds.includes('ssc-cgl'));

    // Age 29 General blocked on ISRO (max 28), allowed with OBC (+3 yrs -> 31)
    const gen29 = matchExamsForProfile(exams, { degree: 'btech', branch: 'cs', age: 29, category: 'gen', percentage: 70 });
    assert.ok(!gen29.some(e => e.id === 'isro-icrb-scientist-cs'));
    const obc29 = matchExamsForProfile(exams, { degree: 'btech', branch: 'cs', age: 29, category: 'obc', percentage: 70 });
    assert.ok(obc29.some(e => e.id === 'isro-icrb-scientist-cs'));
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('RSS discovery crawler parses dates, deduplicates repeat runs, and exposes APIs cleanly', async () => {
  const storeDir = makeTempStore();
  const sampleXml = `<?xml version="1.0"?><rss><channel><item>
    <title>NIELIT NIC Scientist B Recruitment 2026 – Apply Online</title>
    <link>https://www.nic.in/recruitment/</link>
    <pubDate>Thu, 10 Dec 2026 05:00:00 GMT</pubDate>
    <description><![CDATA[NIELIT invites online applications from B.Tech CS IT graduates. Last date to apply till 28 December 2026.]]></description>
  </item></channel></rss>`;

  const mockFetch = async () => ({
    ok: true,
    text: async () => sampleXml,
  });

  try {
    const items = parseRssItems(sampleXml, 'MockFeed');
    assert.equal(items.length, 1);
    assert.equal(parseApplyEndDate(items[0].description), '2026-12-28');

    const firstRun = await runDailyDiscovery({
      storeDir,
      feeds: [{ name: 'MockFeed', url: 'https://example.invalid/feed', sectorHint: 'tech-psu' }],
      geminiApiKey: '',
      fetchFn: mockFetch,
    });
    assert.equal(firstRun.updatedCount, 1);

    // Repeating exact same feed must skip duplicate
    const secondRun = await runDailyDiscovery({
      storeDir,
      feeds: [{ name: 'MockFeed', url: 'https://example.invalid/feed', sectorHint: 'tech-psu' }],
      geminiApiKey: '',
      fetchFn: mockFetch,
    });
    assert.equal(secondRun.addedCount, 0);
    assert.equal(secondRun.updatedCount, 0);
    assert.equal(secondRun.skippedCount, 1);

    const app = createApp({ storeDir });
    const server = app.listen(0);
    const port = server.address().port;
    try {
      const h = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
      assert.equal(h.status, 'ok');
      assert.ok(h.knowledgeCount >= 18);

      const chat = await (
        await fetch(`http://127.0.0.1:${port}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: 'Which exams fit me?',
            profile: { degree: 'btech', branch: 'cs', age: 23, category: 'gen' },
          }),
        })
      ).json();
      assert.ok(chat.reply.includes('ISRO') || chat.reply.includes('NIC'));

      const logs = getKnowledgeLogs(storeDir);
      assert.ok(logs.runs.length >= 2);
      assert.ok(logs.masterMarkdown.includes('# ExamRadar'));
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});
