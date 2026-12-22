import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json'
};

function startStaticServer(dir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const filePath = path.join(dir, urlPath === '/' ? 'index.html' : urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

const AXE_RULES = [
  'label',
  'select-name',
  'form-field-multiple-labels',
  'aria-input-field-name',
  'autocomplete-valid',
  'bypass',
  'region',
  'landmark-one-main',
  'landmark-no-duplicate-main',
  'page-has-heading-one',
  'heading-order',
  'th-has-data-cells',
  'scope-attr-valid'
];

async function runAxe(page, label) {
  const results = await new AxeBuilder({ page })
    .withRules(AXE_RULES)
    .analyze();
  if (results.violations.length > 0) {
    console.error(`[FAIL] ${label} had ${results.violations.length} axe violation(s):`);
    for (const v of results.violations) {
      console.error(`  - ${v.id}: ${v.help}`);
      for (const n of v.nodes) {
        console.error(`      ${n.target.join(' ')} :: ${n.failureSummary}`);
      }
    }
    return results.violations.length;
  }
  console.log(`[PASS] ${label}: 0 violations`);
  return 0;
}

async function verifySkipLink(page, label) {
  await page.keyboard.press('Tab');
  const isSkipFocused = await page.evaluate(() => {
    const active = document.activeElement;
    return Boolean(active && active.matches('a.skip-link[href="#main-content"]'));
  });
  if (!isSkipFocused) {
    console.error(`[FAIL] ${label}: first Tab did not focus a.skip-link[href="#main-content"]`);
    return 1;
  }
  await page.keyboard.press('Enter');
  const mainFocused = await page.evaluate(() => document.activeElement?.id === 'main-content');
  if (!mainFocused) {
    console.error(`[FAIL] ${label}: activating skip link did not move focus to #main-content`);
    return 1;
  }
  console.log(`[PASS] ${label}: skip link focuses #main-content`);
  return 0;
}

const PERSONAL_INPUT_AUTOCOMPLETE = {
  '#applied_position': 'organization-title',
  '#full_name': 'name',
  '#address_line1': 'address-line1',
  '#address_line2': 'address-line2',
  '#birth_date': 'bday',
  '#mobile_number': 'tel',
  '#whatsapp_number': 'tel',
  '#applicant_signature': 'name'
};

async function assertAutocompleteTokens(page, label, expectedMap) {
  const failures = await page.evaluate((map) => {
    const errs = [];
    for (const [selector, expected] of Object.entries(map)) {
      const el = document.querySelector(selector);
      if (!el) {
        errs.push(`${selector}: element not found`);
        continue;
      }
      const actual = (el.getAttribute('autocomplete') || '').trim();
      if (!actual || actual.toLowerCase() === 'off' || actual !== expected) {
        errs.push(`${selector}: expected autocomplete="${expected}", got "${actual || '(missing)'}"`);
      }
    }
    return errs;
  }, expectedMap);

  if (failures.length > 0) {
    console.error(`[FAIL] ${label} autocomplete token check failed:`);
    for (const f of failures) {
      console.error(`  - ${f}`);
    }
    return failures.length;
  }
  console.log(`[PASS] ${label}: all ${Object.keys(expectedMap).length} personal-data autocomplete tokens verified`);
  return 0;
}

const { server, baseUrl } = await startStaticServer(rootDir);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--no-sandbox']
});

let totalViolations = 0;

try {
  const context = await browser.newContext();
  const page = await context.newPage();

  const cdnRequests = [];
  let stylesStatus = null;
  page.on('request', (req) => {
    if (req.url().includes('cdn.tailwindcss.com')) {
      cdnRequests.push(req.url());
    }
  });
  page.on('response', (res) => {
    if (res.url().endsWith('/assets/styles.css')) {
      stylesStatus = res.status();
    }
  });

  await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });

  if (cdnRequests.length > 0) {
    console.error('[FAIL] Unexpected request(s) to cdn.tailwindcss.com:', cdnRequests);
    totalViolations += cdnRequests.length;
  }
  if (stylesStatus !== 200) {
    console.error(`[FAIL] Expected ./assets/styles.css to load with HTTP 200, got ${stylesStatus}`);
    totalViolations += 1;
  } else {
    console.log('[PASS] Static ./assets/styles.css loaded (HTTP 200) with 0 cdn.tailwindcss.com requests');
  }

  // 1. Applicant view (initial) + skip link check
  totalViolations += await verifySkipLink(page, 'job-application: index.html');
  totalViolations += await runAxe(page, 'job-application: Applicant View (initial)');
  totalViolations += await assertAutocompleteTokens(
    page,
    'job-application: Applicant View',
    PERSONAL_INPUT_AUTOCOMPLETE
  );

  // Verify browser autofill formats on birth_date (ISO YYYY-MM-DD and DD/MM/YYYY)
  const bdayAutofillCheck = await page.evaluate(() => {
    const input = document.getElementById('birth_date');
    const ageInput = document.getElementById('age');
    const results = [];
    for (const sample of ['1995-08-14', '14/08/1995']) {
      input.value = sample;
      window.handleBirthDateInput(input.value);
      results.push({
        sample,
        formatted: input.value,
        age: ageInput.value
      });
    }
    return results;
  });
  for (const r of bdayAutofillCheck) {
    const parsedAge = Number(r.age);
    if (r.formatted !== '14 / 08 / 1995' || !Number.isFinite(parsedAge) || parsedAge < 18) {
      console.error('[FAIL] birth_date autofill check failed:', r);
      totalViolations += 1;
    } else {
      console.log(`[PASS] birth_date autofill ("${r.sample}") -> "${r.formatted}", age=${r.age}`);
    }
  }

  // 2. Dynamically cloned experience & reference cards
  await page.evaluate(() => {
    window.addExperienceCard();
    window.addReferenceCard();
  });
  totalViolations += await runAxe(page, 'job-application: Applicant View (cloned cards)');

  // Verify unique IDs on cloned inputs
  const duplicateIds = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    const seen = new Set();
    const dups = [];
    for (const id of ids) {
      if (seen.has(id)) dups.push(id);
      seen.add(id);
    }
    return dups;
  });
  if (duplicateIds.length > 0) {
    console.error('[FAIL] Duplicate IDs detected:', duplicateIds);
    totalViolations += duplicateIds.length;
  }

  // 3. Admin view
  await page.click('#tabAdmin');
  await page.waitForSelector('#adminView:not(.hidden)');
  totalViolations += await runAxe(page, 'job-application: Admin View');

  // 4. Verify all 13 radio groups are wrapped in <fieldset> with <legend>
  const radioAudit = await page.evaluate(() => {
    const radios = [...document.querySelectorAll('input[type="radio"]')];
    const groups = new Set(radios.map((r) => r.name));
    const missingFieldset = [];
    for (const name of groups) {
      const first = document.querySelector(`input[type="radio"][name="${name}"]`);
      const fs = first?.closest('fieldset');
      const legend = fs?.querySelector(':scope > legend');
      if (!fs || !legend || !legend.textContent.trim()) {
        missingFieldset.push(name);
      }
    }
    return { totalGroups: groups.size, missingFieldset };
  });
  if (radioAudit.totalGroups !== 13 || radioAudit.missingFieldset.length > 0) {
    console.error('[FAIL] Radio group fieldset/legend check failed:', radioAudit);
    totalViolations += 1;
  } else {
    console.log(`[PASS] All ${radioAudit.totalGroups} radio groups use <fieldset> and <legend>`);
  }

  // 5. Preview mockup page
  await page.goto(`${baseUrl}/preview_mockup.html`, { waitUntil: 'domcontentloaded' });
  totalViolations += await verifySkipLink(page, 'job-application: preview_mockup.html');
  totalViolations += await runAxe(page, 'job-application: preview_mockup.html');
} finally {
  await browser.close();
  server.close();
}

if (totalViolations > 0) {
  process.exit(1);
}
