// Autonomous Daily Govt Exam Discovery & Incremental Knowledge Pipeline
// 1. Fetches live public RSS feeds (FreeJobAlert, UPSC RSS, Targeted Google News India Govt Tech/Exam RSS)
// 2. Uses Gemini Free API to structure unseen notifications into canonical JSON (gracefully falls back to deterministic parser when key/quota unavailable)
// 3. Runs incremental deduplication + diff-only writes via knowledgeStore.upsertExamKnowledge()

const {
  getAllExams,
  upsertExamKnowledge,
  recordCrawlRun,
  rebuildDerivedFiles,
  DEFAULT_STORE_DIR,
} = require('./knowledgeStore');

const DEFAULT_FEEDS = [
  {
    name: 'UPSC Official Recruitment RSS',
    url: 'https://upsc.gov.in/rss-feed/',
    sectorHint: 'civil-services',
  },
  {
    name: 'FreeJobAlert India Feed',
    url: 'https://www.freejobalert.com/feed/',
    sectorHint: 'general',
  },
  {
    name: 'Google News — Central/Tech Govt Exams',
    url: 'https://news.google.com/rss/search?q=(ISRO+OR+NIC+OR+DRDO+OR+BARC+OR+SSC+OR+IBPS+OR+RRB+OR+SEBI)+recruitment+notification+apply+2026&hl=en-IN&gl=IN&ceid=IN:en',
    sectorHint: 'tech-psu',
  },
  {
    name: 'Google News — Engineering/BTech Sarkari Jobs',
    url: 'https://news.google.com/rss/search?q=(BTech+OR+"Computer+Science"+OR+GATE+OR+RPSC+Programmer)+government+recruitment+notification&hl=en-IN&gl=IN&ceid=IN:en',
    sectorHint: 'tech-psu',
  },
];

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? decodeHtmlEntities(m[1]) : '';
}

function parseRssItems(xmlText, feedName = '') {
  const items = [];
  const itemMatches = String(xmlText || '').match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const raw of itemMatches.slice(0, 15)) {
    const title = extractXmlTag(raw, 'title');
    const link = extractXmlTag(raw, 'link');
    const pubDate = extractXmlTag(raw, 'pubDate');
    const description = extractXmlTag(raw, 'description');
    if (title && link) {
      items.push({ title, link, pubDate, description, feedName });
    }
  }
  return items;
}

const EXCLUDE_NOISE_RE = /\b(gym trainer|coach|cook|peon|driver|gardener|attendant|housekeeping|ward boy|security guard)\b/i;
const GOVT_SIGNAL_RE = /\b(UPSC|SSC|IBPS|RRB|ISRO|DRDO|BARC|NIC|NIELIT|GATE|SEBI|RBI|AAI|RPSC|RSSB|PSU|B\.?Tech|B\.?E\.?|Graduate|Engineer|Scientist|Programmer|Instructor|Officer|Bank|Railway|Recruitment|Exam|Notification|Vacancy|Admit Card|Apply)\b/i;

function isRelevantExamItem(item) {
  const text = `${item.title} ${item.description}`;
  if (EXCLUDE_NOISE_RE.test(text) && !/\b(officer|engineer|scientist|ssc|upsc|ibps|rrb)\b/i.test(text)) {
    return false;
  }
  return GOVT_SIGNAL_RE.test(text);
}

function parseApplyEndDate(text) {
  const months = {
    january: '01', jan: '01', february: '02', feb: '02', march: '03', mar: '03',
    april: '04', apr: '04', may: '05', june: '06', jun: '06', july: '07', jul: '07',
    august: '08', aug: '08', september: '09', sep: '09', sept: '09',
    october: '10', oct: '10', november: '11', nov: '11', december: '12', dec: '12',
  };
  const m1 = text.match(/(?:till|last date|deadline|before|upto|up to|closes on)[^0-9]{0,20}(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s+(20\d{2})/i);
  if (m1) {
    const dd = m1[1].padStart(2, '0');
    const mm = months[m1[2].toLowerCase()];
    if (mm) return `${m1[3]}-${mm}-${dd}`;
  }
  const m2 = text.match(/(?:till|last date|before)[^0-9]{0,16}(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2})/i);
  if (m2) {
    return `${m2[3]}-${m2[2].padStart(2, '0')}-${m2[1].padStart(2, '0')}`;
  }
  return null;
}

function matchKnownSeedId(text) {
  const lower = text.toLowerCase();
  if (/\bssc\s+cgl\b/.test(lower)) return 'ssc-cgl';
  if (/\bssc\s+chsl\b/.test(lower)) return 'ssc-chsl';
  if (/\bssc\s+je\b/.test(lower)) return 'ssc-je';
  if (/\bibps\s+so\b.*\bit\b|\bibps\s+specialist/.test(lower)) return 'ibps-so-it';
  if (/\bibps\s+po\b/.test(lower)) return 'ibps-po';
  if (/\bisro\b.*\b(scientist|icrb)\b/.test(lower)) return 'isro-icrb-scientist-cs';
  if (/\bnic\b.*\bscientist/.test(lower)) return 'nic-scientist-b';
  if (/\bdrdo\b.*\bscientist/.test(lower)) return 'drdo-rac-scientist-b';
  if (/\bbarc\b.*\b(oces|dgfs|scientific officer)/.test(lower)) return 'barc-oces-dgfs';
  if (/\brbi\b.*\bgrade\s*b\b/.test(lower)) return 'rbi-grade-b-general';
  if (/\bsebi\b.*\bgrade\s*a\b.*\bit\b/.test(lower)) return 'sebi-grade-a-it';
  if (/\baai\b.*\batc\b|\bairports authority\b.*\bair traffic/.test(lower)) return 'aai-atc-junior-executive';
  if (/\brpsc\b.*\bprogrammer\b/.test(lower)) return 'rpsc-programmer';
  if (/\bcomputer instructor\b|\banudeshak\b/.test(lower)) return 'rssb-computer-instructor';
  if (/\brrb\b.*\b(ntpc|station master)\b/.test(lower)) return 'rrb-ntpc-graduate';
  if (/\brrb\b.*\bje\b/.test(lower)) return 'rrb-je-it-technical';
  if (/\bupsc\b.*\b(civil services|ias|cse)\b/.test(lower)) return 'upsc-cse';
  if (/\bupsc\b.*\b(cds|afcat)\b/.test(lower)) return 'upsc-cds-ota';
  if (/\bgate\b.*\bpsu\b/.test(lower)) return 'gate-psu-cs';
  if (/\bnielit\b.*\bscientist/.test(lower)) return 'nielit-scientist-c-stqc';
  return null;
}

function deterministicStructureItem(item, sectorHint = 'central-ssc') {
  const combined = `${item.title}. ${item.description}`;
  const cleanTitle = item.title
    .replace(/\s*[-–|]\s*(Live|Latest|Update|Check|Jagran Josh|Shiksha\.com|Times of India|Hindustan Times|NDTV|Indian Express|Adda247|PW|Careers360|Education Times|Testbook|LiveMint|The Hindu|News18|India Today).*$/i, '')
    .replace(/\s*[–—-]\s*(Apply Online|Notification Out|Walkin).*$/i, '')
    .trim();

  if (cleanTitle.length < 10) return null;

  const knownId = matchKnownSeedId(combined);
  // Skip post-exam noise (admit card/answer key/result) and generic guides unless matching a core tracked exam
  if (!knownId && /\b(highest paying|full forms|top 10|best jobs|how to prepare|list of|salary guide|answer key|admit card|hall ticket|result out|cut off|internship)\b/i.test(cleanTitle)) {
    return null;
  }

  const slug = knownId || cleanTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 56);

  const lower = combined.toLowerCase();
  const degrees = new Set();
  if (/b\.?tech|b\.?e\.?|engineering|engineer|scientist/.test(lower)) { degrees.add('btech'); degrees.add('be'); }
  if (/mca|m\.?tech/.test(lower)) { degrees.add('mca'); degrees.add('mtech'); }
  if (/bca|b\.?sc.*(cs|it)/.test(lower)) { degrees.add('bca'); degrees.add('bsc_cs'); }
  if (/diploma|polytechnic/.test(lower)) { degrees.add('diploma'); }
  if (/12th|10\+2|higher secondary/.test(lower)) { degrees.add('12th'); }
  if (degrees.size === 0 || /graduate|bachelor|any degree|consultant|officer|po|cgl|upsc|rbi/.test(lower)) {
    degrees.add('any_graduate');
  }

  const branches = new Set();
  if (/computer|cse|it\b|software|programmer|cyber|data/.test(lower)) { branches.add('cs'); branches.add('it'); }
  if (/electronics|ece/.test(lower)) branches.add('ece');
  if (/electrical/.test(lower)) branches.add('ee');
  if (/mechanical/.test(lower)) branches.add('me');
  if (/civil\b/.test(lower)) branches.add('ce');
  if (branches.size === 0) branches.add('all');

  const applyEnd = parseApplyEndDate(combined);
  const status = applyEnd ? 'open' : 'upcoming';

  let sector = sectorHint;
  if (/isro|drdo|barc|nic|nielit|it\b|software|engineer|scientist/.test(lower)) sector = 'tech-psu';
  else if (/bank|ibps|rbi|sbi|sebi/.test(lower)) sector = 'banking-finance';
  else if (/railway|rrb/.test(lower)) sector = 'railways';
  else if (/rpsc|rssb|state|university/.test(lower)) sector = 'state-it';
  else if (/upsc|civil|ias/.test(lower)) sector = 'civil-services';

  const orgMatch = combined.match(/^([A-Z][A-Za-z0-9\s,&()]{3,55}?)\s+(?:has released|has published|Recruitment|Notification)/);
  const organization = orgMatch ? orgMatch[1].trim() : cleanTitle.split(/\s+/).slice(0, 3).join(' ');

  return {
    id: slug,
    title: cleanTitle,
    shortName: cleanTitle.slice(0, 30),
    organization,
    sector,
    level: 'Official Notification / Discovered Update',
    eligibility: {
      degrees: [...degrees],
      branches: [...branches],
      minAge: 18,
      maxAge: 35,
      ageRelaxation: { obc: 3, sc: 5, st: 5, pwbd: 10 },
      minPercentage: 0,
      note: item.description ? item.description.slice(0, 220) : `Extracted from ${item.feedName}`,
    },
    timeline: {
      notificationDate: item.pubDate ? new Date(item.pubDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
      applyStart: 'As per notice',
      applyEnd,
      examDate: 'Check Official Notice',
      frequency: 'Notification-Based',
      status,
    },
    vacancies: 'See official notice',
    salary: {
      payLevel: 'As per Govt Pay Matrix',
      basicPayInr: 0,
      inHandEstimate: 'Check notification pay scale',
    },
    applicationFee: 'Refer official notification',
    simpleBullets: [
      item.description ? decodeHtmlEntities(item.description).slice(0, 220) : `Notification: ${cleanTitle}`,
      applyEnd ? `Application window closes on ${applyEnd}.` : 'Verify official apply deadline and detailed category eligibility on portal link.',
      `Discovered automatically via ${item.feedName || 'Live Feed'}.`,
    ],
    selectionStages: ['As notified (Written / Interview / DV)'],
    syllabus: { subjects: [] },
    links: {
      officialSite: item.link,
      notificationUrl: item.link,
      applyUrl: item.link,
    },
    source: {
      type: 'rss-crawler',
      feed: item.feedName,
      pubDate: item.pubDate || '',
    },
  };
}

async function structureWithGemini(items, apiKey, model = 'gemini-2.5-flash') {
  if (!apiKey || !items.length) return null;

  const trimmed = items.slice(0, 8).map((it, idx) => ({
    idx,
    title: it.title.slice(0, 140),
    description: it.description.slice(0, 260),
    link: it.link,
    pubDate: it.pubDate,
  }));

  const prompt = `You are a strict Indian Government Exam Metadata Extractor.
Analyze these fresh recruitment feed items and convert ONLY genuine government/PSU/banking/defence/tech recruitment notifications into a JSON array.
Skip general career advice articles, blogs, or unrelated non-govt ads.

For each genuine notification return JSON with fields:
- id (lowercase kebab-case canonical slug; reuse exact known IDs if matching: isro-icrb-scientist-cs, nic-scientist-b, drdo-rac-scientist-b, barc-oces-dgfs, ibps-so-it, sebi-grade-a-it, rbi-grade-b-general, aai-atc-junior-executive, rpsc-programmer, rssb-computer-instructor, ssc-cgl, ssc-chsl, ssc-je, upsc-cse, upsc-cds-ota, ibps-po, rrb-ntpc-graduate, rrb-je-it-technical)
- title
- shortName (max 28 chars)
- organization
- sector ("tech-psu" | "central-ssc" | "banking-finance" | "state-it" | "defence" | "civil-services" | "railways")
- degrees (subset of ["12th","diploma","bca","bsc_cs","btech","be","mca","mtech","any_graduate"])
- branches (subset of ["cs","it","ece","ee","me","ce","all"])
- minAge (number, default 18)
- maxAge (number, default 32)
- applyEnd (YYYY-MM-DD string if explicitly known, otherwise null)
- status ("open" | "upcoming")
- vacancies (short string)
- payLevel (short string)
- simpleBullets (array of 3 concise plain-English bullet strings explaining eligibility, process, and key dates)
- link (copy from input item)

Items:
${JSON.stringify(trimmed)}

Respond ONLY with valid JSON array, no markdown fence.`;

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return null;
    const cleaned = rawText.replace(/^```json\s*|\s*```$/g, '').trim();
    const arr = JSON.parse(cleaned);
    if (!Array.isArray(arr)) return null;

    return arr.map(entry => ({
      id: entry.id,
      title: entry.title,
      shortName: entry.shortName || entry.title?.slice(0, 28),
      organization: entry.organization || 'Govt Recruitment Body',
      sector: entry.sector || 'central-ssc',
      level: 'Official Govt Recruitment',
      eligibility: {
        degrees: Array.isArray(entry.degrees) && entry.degrees.length ? entry.degrees : ['any_graduate'],
        branches: Array.isArray(entry.branches) && entry.branches.length ? entry.branches : ['all'],
        minAge: Number(entry.minAge) || 18,
        maxAge: Number(entry.maxAge) || 32,
        ageRelaxation: { obc: 3, sc: 5, st: 5, pwbd: 10 },
        minPercentage: 0,
        note: (entry.simpleBullets && entry.simpleBullets[0]) || entry.title,
      },
      timeline: {
        notificationDate: new Date().toISOString().slice(0, 10),
        applyStart: 'See official link',
        applyEnd: entry.applyEnd || null,
        examDate: 'Check notice',
        frequency: 'Notification-Based',
        status: entry.applyEnd ? 'open' : (entry.status || 'upcoming'),
      },
      vacancies: entry.vacancies || 'See official notice',
      salary: {
        payLevel: entry.payLevel || 'Govt Pay Scale',
        basicPayInr: 0,
        inHandEstimate: 'Check notification',
      },
      applicationFee: 'Refer official notification',
      simpleBullets: Array.isArray(entry.simpleBullets) ? entry.simpleBullets.slice(0, 4) : [],
      selectionStages: ['Written / CBT / Interview as notified'],
      syllabus: { subjects: [] },
      links: {
        officialSite: entry.link || '',
        notificationUrl: entry.link || '',
        applyUrl: entry.link || '',
      },
      source: {
        type: 'gemini-rss-extractor',
        model,
      },
    }));
  } catch {
    return null;
  }
}

async function fetchFeedItems(feed, fetchFn = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetchFn(feed.url, {
      headers: { 'User-Agent': 'ExamRadar-Bot/1.0 (+https://github.com/R-V-2003)' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const xml = await res.text();
    return parseRssItems(xml, feed.name).map(it => ({ ...it, sectorHint: feed.sectorHint }));
  } catch {
    clearTimeout(timer);
    return [];
  }
}

async function runDailyDiscovery({
  storeDir = DEFAULT_STORE_DIR,
  feeds = DEFAULT_FEEDS,
  geminiApiKey = process.env.GEMINI_API_KEY || '',
  geminiModel = process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  fetchFn = fetch,
} = {}) {
  const start = Date.now();
  getAllExams(storeDir);

  const feedResults = await Promise.all(feeds.map(f => fetchFeedItems(f, fetchFn)));
  const rawItems = feedResults.flat();
  const relevant = rawItems.filter(isRelevantExamItem);

  let structuredCandidates = null;
  let mode = 'rss-deterministic';

  if (geminiApiKey && relevant.length > 0) {
    structuredCandidates = await structureWithGemini(relevant, geminiApiKey, geminiModel);
    if (structuredCandidates && structuredCandidates.length > 0) {
      mode = 'gemini+rss';
    }
  }

  if (!structuredCandidates) {
    structuredCandidates = relevant
      .map(it => deterministicStructureItem(it, it.sectorHint))
      .filter(Boolean);
  }

  // Deduplicate candidates within this single batch before upserting
  const uniqueById = new Map();
  for (const cand of structuredCandidates) {
    if (cand && cand.id && !uniqueById.has(cand.id)) {
      uniqueById.set(cand.id, cand);
    }
  }

  let addedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  const changes = [];

  for (const cand of uniqueById.values()) {
    const res = upsertExamKnowledge(cand, { storeDir, rebuild: false });
    if (res.status === 'added') {
      addedCount++;
      changes.push({ action: 'added', id: res.exam.id, title: res.exam.title });
    } else if (res.status === 'updated') {
      updatedCount++;
      changes.push({ action: 'updated', id: res.exam.id, title: res.exam.title, changedFields: res.changedFields });
    } else {
      skippedCount++;
    }
  }

  if (addedCount > 0 || updatedCount > 0) {
    rebuildDerivedFiles(storeDir);
  }

  const runReport = {
    runId: `run-${Date.now()}`,
    ranAt: new Date().toISOString(),
    mode,
    feedsScanned: feeds.length,
    rawItemsFetched: rawItems.length,
    itemsEvaluated: uniqueById.size,
    addedCount,
    updatedCount,
    skippedCount,
    durationMs: Date.now() - start,
    changes: changes.slice(0, 15),
    notes: geminiApiKey
      ? `Synced via ${mode} (${uniqueById.size} unique exam notices checked against Knowledge hash)`
      : `Synced via RSS + deterministic extractor (${uniqueById.size} checked; add GEMINI_API_KEY for AI PDF/notice extraction)`,
  };

  recordCrawlRun(runReport, storeDir);
  return runReport;
}

module.exports = {
  DEFAULT_FEEDS,
  parseRssItems,
  parseApplyEndDate,
  isRelevantExamItem,
  deterministicStructureItem,
  runDailyDiscovery,
};
