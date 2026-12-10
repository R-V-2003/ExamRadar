const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const express = require('express');
const cors = require('cors');

const {
  ensureStoreInitialized,
  getAllExams,
  getExamById,
  getKnowledgeLogs,
} = require('./services/knowledgeStore');
const {
  matchExamsForProfile,
  DEGREE_LABELS,
  BRANCH_LABELS,
} = require('./services/eligibilityMatcher');
const { runDailyDiscovery } = require('./services/discoveryCrawler');
const { askExamMentor } = require('./services/groqAdvisor');

function createApp({ storeDir } = {}) {
  ensureStoreInitialized(storeDir);

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (req, res) => {
    const exams = getAllExams(storeDir);
    const logs = getKnowledgeLogs(storeDir);
    res.json({
      status: 'ok',
      app: 'ExamRadar',
      timestamp: new Date().toISOString(),
      knowledgeCount: exams.length,
      openFormsCount: exams.filter(e => ['open', 'closing_soon'].includes(e.timeline?.status)).length,
      latestRun: logs.runs[0] || null,
      aiConfigured: {
        gemini: Boolean(process.env.GEMINI_API_KEY),
        groq: Boolean(process.env.GROQ_API_KEY),
      },
    });
  });

  app.get('/api/meta', (req, res) => {
    res.json({
      degrees: Object.entries(DEGREE_LABELS).map(([id, label]) => ({ id, label })),
      branches: Object.entries(BRANCH_LABELS).map(([id, label]) => ({ id, label })),
      categories: [
        { id: 'gen', label: 'General (UR)' },
        { id: 'ews', label: 'EWS' },
        { id: 'obc', label: 'OBC (NCL)' },
        { id: 'sc', label: 'SC' },
        { id: 'st', label: 'ST' },
        { id: 'pwbd', label: 'PwBD' },
      ],
      sectors: [
        { id: 'all', label: 'All Sectors' },
        { id: 'tech-psu', label: 'Tech / PSU / Research' },
        { id: 'banking-finance', label: 'Banking & Regulatory' },
        { id: 'state-it', label: 'State IT & Tech Cadre' },
        { id: 'central-ssc', label: 'Central SSC Ministries' },
        { id: 'civil-services', label: 'UPSC Civil Services' },
        { id: 'defence', label: 'Defence & R&D' },
        { id: 'railways', label: 'Railways (RRB)' },
      ],
    });
  });

  app.get('/api/exams', (req, res) => {
    const profile = {
      degree: req.query.degree || 'btech',
      branch: req.query.branch || 'cs',
      age: req.query.age ? Number(req.query.age) : 23,
      category: req.query.category || 'gen',
      sector: req.query.sector || 'all',
      percentage: req.query.percentage !== undefined ? req.query.percentage : '',
    };
    const includeIneligible = req.query.includeIneligible === 'true';
    const all = getAllExams(storeDir);
    const matched = matchExamsForProfile(all, profile, { includeIneligible });

    res.json({
      totalTracked: all.length,
      eligibleCount: matched.filter(m => m.match.eligible).length,
      profile,
      exams: matched,
    });
  });

  app.get('/api/exams/:id', (req, res) => {
    const exam = getExamById(req.params.id, storeDir);
    if (!exam) return res.status(404).json({ error: 'Exam record not found in Knowledge Store.' });
    res.json(exam);
  });

  app.get('/api/knowledge/logs', (req, res) => {
    const logs = getKnowledgeLogs(storeDir);
    res.json(logs);
  });

  app.post('/api/crawl', async (req, res) => {
    const requiredKey = process.env.CRAWL_ADMIN_KEY;
    if (requiredKey) {
      const provided = req.header('x-admin-key') || req.body?.adminKey;
      if (provided !== requiredKey) {
        return res.status(403).json({ error: 'Valid crawl key required in production mode.' });
      }
    }
    try {
      const report = await runDailyDiscovery({ storeDir });
      res.json({ ok: true, report });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Discovery crawl failed' });
    }
  });

  app.post('/api/chat', async (req, res) => {
    const { message, profile, focusedExamId, history } = req.body || {};
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'Message is required.' });
    }
    try {
      const result = await askExamMentor({
        message: String(message),
        profile: profile || {},
        focusedExamId: focusedExamId || null,
        history: Array.isArray(history) ? history : [],
        storeDir,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Mentor query failed' });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.join(__dirname, '..', 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 5060;
  const app = createApp();
  app.listen(PORT, () => {
    console.log(`ExamRadar server listening on http://localhost:${PORT}`);
  });
}

module.exports = { createApp };
