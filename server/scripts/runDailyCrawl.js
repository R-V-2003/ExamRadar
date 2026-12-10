const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
const { runDailyDiscovery } = require('../services/discoveryCrawler');

(async () => {
  try {
    console.log('Starting ExamRadar daily govt notification discovery...');
    const report = await runDailyDiscovery();
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Daily crawl failed:', err);
    process.exit(1);
  }
})();
