const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SEED_EXAMS } = require('../data/seedCatalog');

const DEFAULT_STORE_DIR = path.join(__dirname, '..', '..', 'knowledge');

function resolvePaths(storeDir = DEFAULT_STORE_DIR) {
  return {
    root: storeDir,
    examsDir: path.join(storeDir, 'exams'),
    indexFile: path.join(storeDir, 'index.json'),
    changelogFile: path.join(storeDir, 'changelog.json'),
    runsFile: path.join(storeDir, 'crawl-runs.json'),
    masterMdFile: path.join(storeDir, 'KNOWLEDGE_MASTER.md'),
  };
}

function stableSortObject(val) {
  if (Array.isArray(val)) return val.map(stableSortObject);
  if (val && typeof val === 'object') {
    return Object.keys(val)
      .sort()
      .reduce((acc, k) => {
        acc[k] = stableSortObject(val[k]);
        return acc;
      }, {});
  }
  return val;
}

function computeExamFingerprint(exam) {
  const canonical = stableSortObject({
    id: exam.id,
    title: exam.title || '',
    shortName: exam.shortName || '',
    organization: exam.organization || '',
    sector: exam.sector || '',
    level: exam.level || '',
    eligibility: exam.eligibility || {},
    timeline: exam.timeline || {},
    vacancies: exam.vacancies || '',
    salary: exam.salary || {},
    applicationFee: exam.applicationFee || '',
    simpleBullets: exam.simpleBullets || [],
    selectionStages: exam.selectionStages || [],
    syllabus: exam.syllabus || {},
    links: exam.links || {},
  });
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function ensureStoreInitialized(storeDir = DEFAULT_STORE_DIR) {
  const p = resolvePaths(storeDir);
  fs.mkdirSync(p.examsDir, { recursive: true });

  const existingFiles = fs.readdirSync(p.examsDir).filter(f => f.endsWith('.json'));
  if (existingFiles.length === 0) {
    const now = new Date().toISOString();
    const initialChangelog = [];
    for (const seed of SEED_EXAMS) {
      const record = {
        ...seed,
        source: seed.source || { type: 'verified-seed', feed: 'Core Govt Exam Catalog' },
        contentHash: computeExamFingerprint(seed),
        discoveredAt: now,
        updatedAt: now,
        updateHistory: [],
      };
      writeJson(path.join(p.examsDir, `${record.id}.json`), record);
      initialChangelog.push({
        at: now,
        action: 'added',
        examId: record.id,
        title: record.title,
        changedFields: ['initial_seed'],
        summary: `Indexed core verified exam: ${record.shortName}`,
      });
    }
    writeJson(p.changelogFile, initialChangelog.slice(0, 200));
    writeJson(p.runsFile, []);
    rebuildDerivedFiles(storeDir);
  } else if (!fs.existsSync(p.indexFile) || !fs.existsSync(p.masterMdFile)) {
    rebuildDerivedFiles(storeDir);
  }
}

function getAllExams(storeDir = DEFAULT_STORE_DIR) {
  ensureStoreInitialized(storeDir);
  const p = resolvePaths(storeDir);
  const files = fs.readdirSync(p.examsDir).filter(f => f.endsWith('.json')).sort();
  return files
    .map(f => readJsonSafe(path.join(p.examsDir, f), null))
    .filter(Boolean)
    .sort((a, b) => {
      const aOpen = a.timeline?.status === 'open' || a.timeline?.status === 'closing_soon' ? 0 : 1;
      const bOpen = b.timeline?.status === 'open' || b.timeline?.status === 'closing_soon' ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      return (a.shortName || a.title).localeCompare(b.shortName || b.title);
    });
}

function getExamById(id, storeDir = DEFAULT_STORE_DIR) {
  ensureStoreInitialized(storeDir);
  const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const p = resolvePaths(storeDir);
  return readJsonSafe(path.join(p.examsDir, `${safeId}.json`), null);
}

function rebuildDerivedFiles(storeDir = DEFAULT_STORE_DIR) {
  const p = resolvePaths(storeDir);
  const files = fs.readdirSync(p.examsDir).filter(f => f.endsWith('.json')).sort();
  const exams = files.map(f => readJsonSafe(path.join(p.examsDir, f), null)).filter(Boolean);

  writeJson(p.indexFile, {
    generatedAt: new Date().toISOString(),
    totalExams: exams.length,
    exams: exams.map(e => ({
      id: e.id,
      title: e.title,
      shortName: e.shortName,
      organization: e.organization,
      sector: e.sector,
      degrees: e.eligibility?.degrees || [],
      branches: e.eligibility?.branches || [],
      status: e.timeline?.status || 'upcoming',
      applyEnd: e.timeline?.applyEnd || null,
      basicPayInr: e.salary?.basicPayInr || 0,
      updatedAt: e.updatedAt,
      contentHash: e.contentHash,
    })),
  });

  // Regenerate single master Markdown knowledge summary
  const lines = [
    '# ExamRadar — Master Government Exam Knowledge Sheet',
    '',
    `> Auto-generated from structured files in \`knowledge/exams/\` (${exams.length} exams tracked).`,
    `> Last synced: ${new Date().toISOString()}`,
    '',
    '| Exam | Organization | Eligible Degrees / Branches | Status / Deadline | Basic Pay (₹) | Apply Portal |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
  ];
  for (const e of exams) {
    const deg = (e.eligibility?.degrees || []).join(', ');
    const br = (e.eligibility?.branches || []).join(', ');
    const deadline = e.timeline?.applyEnd || e.timeline?.examDate || e.timeline?.status || 'Upcoming';
    const pay = e.salary?.basicPayInr ? `₹${Number(e.salary.basicPayInr).toLocaleString('en-IN')}` : e.salary?.payLevel || 'Per notice';
    const link = e.links?.applyUrl || e.links?.officialSite || '';
    lines.push(`| **${e.title}** | ${e.organization} | ${deg} (${br}) | ${deadline} | ${pay} | ${link} |`);
  }
  lines.push('');
  fs.writeFileSync(p.masterMdFile, lines.join('\n'), 'utf8');
}

function mergeExamRecords(existing, incoming) {
  const isVerifiedSeed = existing.source?.type === 'verified-seed';
  const hasCuratedPay = Number(existing.salary?.basicPayInr) > 0;
  const hasMeaningfulFee = existing.applicationFee && !/^refer official/i.test(existing.applicationFee);
  const hasMeaningfulStages = (existing.selectionStages || []).length > 0 && !String(existing.selectionStages[0]).startsWith('As notified');

  const merged = {
    ...existing,
    title: isVerifiedSeed ? existing.title : (incoming.title || existing.title),
    shortName: isVerifiedSeed ? existing.shortName : (incoming.shortName || existing.shortName),
    organization: isVerifiedSeed ? existing.organization : (incoming.organization || existing.organization),
    sector: isVerifiedSeed ? existing.sector : (incoming.sector || existing.sector),
    level: isVerifiedSeed ? existing.level : (incoming.level || existing.level),
    eligibility: {
      ...(existing.eligibility || {}),
      ...(isVerifiedSeed ? {} : (incoming.eligibility || {})),
      degrees: (isVerifiedSeed ? existing.eligibility?.degrees : (incoming.eligibility?.degrees?.length ? incoming.eligibility.degrees : existing.eligibility?.degrees)) || [],
      branches: (isVerifiedSeed ? existing.eligibility?.branches : (incoming.eligibility?.branches?.length ? incoming.eligibility.branches : existing.eligibility?.branches)) || [],
      note: isVerifiedSeed
        ? (existing.eligibility?.note || incoming.eligibility?.note || '')
        : (incoming.eligibility?.note || existing.eligibility?.note || ''),
    },
    timeline: {
      ...(existing.timeline || {}),
      ...(incoming.timeline || {}),
      applyStart: incoming.timeline?.applyStart && incoming.timeline.applyStart !== 'As per notice'
        ? incoming.timeline.applyStart
        : existing.timeline?.applyStart,
      examDate: incoming.timeline?.examDate && !/^check official/i.test(incoming.timeline.examDate)
        ? incoming.timeline.examDate
        : existing.timeline?.examDate,
      frequency: existing.timeline?.frequency || incoming.timeline?.frequency,
      applyEnd: incoming.timeline?.applyEnd !== undefined && incoming.timeline?.applyEnd !== null
        ? incoming.timeline.applyEnd
        : existing.timeline?.applyEnd || null,
    },
    vacancies: incoming.vacancies && incoming.vacancies !== 'See official notice' ? incoming.vacancies : existing.vacancies,
    salary: {
      ...(existing.salary || {}),
      payLevel: hasCuratedPay ? existing.salary.payLevel : (incoming.salary?.payLevel || existing.salary?.payLevel),
      basicPayInr: incoming.salary?.basicPayInr || existing.salary?.basicPayInr || 0,
      inHandEstimate: hasCuratedPay ? existing.salary.inHandEstimate : (incoming.salary?.inHandEstimate || existing.salary?.inHandEstimate || ''),
    },
    applicationFee: hasMeaningfulFee ? existing.applicationFee : (incoming.applicationFee || existing.applicationFee),
    simpleBullets: isVerifiedSeed
      ? (existing.simpleBullets || [])
      : ((incoming.simpleBullets?.length >= 2 ? incoming.simpleBullets : existing.simpleBullets) || []),
    selectionStages: hasMeaningfulStages
      ? existing.selectionStages
      : ((incoming.selectionStages?.length ? incoming.selectionStages : existing.selectionStages) || []),
    syllabus: (existing.syllabus?.subjects?.length ? existing.syllabus : incoming.syllabus) || { subjects: [] },
    links: {
      officialSite: existing.links?.officialSite || incoming.links?.officialSite || '',
      notificationUrl: incoming.links?.notificationUrl || existing.links?.notificationUrl || '',
      applyUrl: existing.links?.applyUrl || incoming.links?.applyUrl || '',
    },
  };
  return merged;
}

function detectChangedFields(prev, next) {
  const fields = ['title', 'organization', 'sector', 'eligibility', 'timeline', 'vacancies', 'salary', 'applicationFee', 'simpleBullets', 'selectionStages', 'syllabus', 'links'];
  const changed = [];
  for (const f of fields) {
    if (JSON.stringify(stableSortObject(prev[f])) !== JSON.stringify(stableSortObject(next[f]))) {
      changed.push(f);
    }
  }
  return changed;
}

function upsertExamKnowledge(candidate, { storeDir = DEFAULT_STORE_DIR, rebuild = true } = {}) {
  ensureStoreInitialized(storeDir);
  if (!candidate || !candidate.id || !candidate.title) {
    return { status: 'skipped', reason: 'missing_required_fields' };
  }

  const cleanId = String(candidate.id).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
  if (!cleanId) return { status: 'skipped', reason: 'invalid_id' };

  const p = resolvePaths(storeDir);
  const examPath = path.join(p.examsDir, `${cleanId}.json`);
  const existing = readJsonSafe(examPath, null);
  const now = new Date().toISOString();

  if (!existing) {
    const newRecord = {
      ...candidate,
      id: cleanId,
      shortName: candidate.shortName || candidate.title.slice(0, 28),
      source: candidate.source || { type: 'crawler', discoveredVia: 'daily-pipeline' },
      contentHash: '',
      discoveredAt: now,
      updatedAt: now,
      updateHistory: [],
    };
    newRecord.contentHash = computeExamFingerprint(newRecord);
    writeJson(examPath, newRecord);

    const changelog = readJsonSafe(p.changelogFile, []);
    changelog.unshift({
      at: now,
      action: 'added',
      examId: cleanId,
      title: newRecord.title,
      changedFields: ['new_notification'],
      summary: `Discovered & indexed new exam: ${newRecord.title}`,
    });
    writeJson(p.changelogFile, changelog.slice(0, 200));
    if (rebuild) rebuildDerivedFiles(storeDir);
    return { status: 'added', exam: newRecord };
  }

  // Merge non-destructively and check if anything materially changed
  const candidateNormalized = { ...candidate, id: cleanId };
  const merged = mergeExamRecords(existing, candidateNormalized);
  const newHash = computeExamFingerprint(merged);

  if (newHash === existing.contentHash) {
    return { status: 'skipped', reason: 'identical_knowledge', exam: existing };
  }

  const changedFields = detectChangedFields(existing, merged);
  if (changedFields.length === 0) {
    return { status: 'skipped', reason: 'no_field_diff', exam: existing };
  }

  const updateNote = {
    at: now,
    changedFields,
    sourceUrl: candidate.links?.notificationUrl || candidate.links?.applyUrl || '',
  };
  merged.contentHash = newHash;
  merged.updatedAt = now;
  merged.source = existing.source?.type === 'verified-seed' ? existing.source : (candidate.source || existing.source);
  merged.updateHistory = [updateNote, ...(existing.updateHistory || [])].slice(0, 25);

  writeJson(examPath, merged);

  const changelog = readJsonSafe(p.changelogFile, []);
  changelog.unshift({
    at: now,
    action: 'updated',
    examId: cleanId,
    title: merged.title,
    changedFields,
    summary: `Updated ${changedFields.join(', ')} for ${merged.shortName || merged.title}`,
  });
  writeJson(p.changelogFile, changelog.slice(0, 200));
  if (rebuild) rebuildDerivedFiles(storeDir);
  return { status: 'updated', changedFields, exam: merged };
}

function recordCrawlRun(runReport, storeDir = DEFAULT_STORE_DIR) {
  ensureStoreInitialized(storeDir);
  const p = resolvePaths(storeDir);
  const runs = readJsonSafe(p.runsFile, []);
  runs.unshift(runReport);
  writeJson(p.runsFile, runs.slice(0, 50));
}

function getKnowledgeLogs(storeDir = DEFAULT_STORE_DIR) {
  ensureStoreInitialized(storeDir);
  const p = resolvePaths(storeDir);
  return {
    changelog: readJsonSafe(p.changelogFile, []),
    runs: readJsonSafe(p.runsFile, []),
    masterMarkdown: fs.existsSync(p.masterMdFile) ? fs.readFileSync(p.masterMdFile, 'utf8') : '',
  };
}

module.exports = {
  DEFAULT_STORE_DIR,
  ensureStoreInitialized,
  getAllExams,
  getExamById,
  upsertExamKnowledge,
  recordCrawlRun,
  getKnowledgeLogs,
  rebuildDerivedFiles,
  computeExamFingerprint,
};
