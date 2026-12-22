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

async function runAxe(page, label) {
  const results = await new AxeBuilder({ page })
    .withRules(['label', 'select-name', 'form-field-multiple-labels', 'aria-input-field-name', 'autocomplete-valid'])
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

async function assertNonTextContrast(page, label, minRatio = 3.0) {
  const result = await page.evaluate((threshold) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    function parseColor(colorStr) {
      if (!colorStr || colorStr === 'transparent' || colorStr === 'none') {
        return { r: 0, g: 0, b: 0, a: 0 };
      }
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = 'rgba(0, 0, 0, 0)';
      ctx.fillStyle = colorStr;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    }

    function compositeOver(fg, bg) {
      const a = fg.a;
      return {
        r: Math.round(fg.r * a + bg.r * (1 - a)),
        g: Math.round(fg.g * a + bg.g * (1 - a)),
        b: Math.round(fg.b * a + bg.b * (1 - a)),
        a: 1
      };
    }

    function relLum({ r, g, b }) {
      const [rs, gs, bs] = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
    }

    function contrast(c1, c2) {
      const l1 = relLum(c1);
      const l2 = relLum(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    function getEffectiveBg(el) {
      const layers = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const bg = parseColor(getComputedStyle(cur).backgroundColor);
        if (bg.a > 0) layers.push(bg);
        cur = cur.parentElement;
      }
      let base = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = layers.length - 1; i >= 0; i--) {
        base = compositeOver(layers[i], base);
      }
      return base;
    }

    function describeEl(el) {
      if (el.id) return `${el.tagName.toLowerCase()}#${el.id}`;
      const cls = typeof el.className === 'string'
        ? el.className.trim().split(/\s+/).slice(0, 3).join('.')
        : '';
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}`;
    }

    const selector = 'input:not([type="hidden"]), select, textarea, button, [role="button"], [role="combobox"], [role="textbox"], [role="checkbox"], [role="radio"], [role="switch"], .choice-pill';
    const failures = [];
    let checked = 0;

    for (const el of document.querySelectorAll(selector)) {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) continue;

      const isFormControl = ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName);
      const isNativeCheckRadio = el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type) && cs.appearance !== 'none';

      const parentBg = getEffectiveBg(el.parentElement || document.body);
      const elBgRaw = parseColor(cs.backgroundColor);
      const elBg = elBgRaw.a > 0 ? compositeOver(elBgRaw, parentBg) : parentBg;
      const fillRatio = contrast(elBg, parentBg);

      const sides = [
        [parseFloat(cs.borderTopWidth), cs.borderTopStyle, cs.borderTopColor],
        [parseFloat(cs.borderRightWidth), cs.borderRightStyle, cs.borderRightColor],
        [parseFloat(cs.borderBottomWidth), cs.borderBottomStyle, cs.borderBottomColor],
        [parseFloat(cs.borderLeftWidth), cs.borderLeftStyle, cs.borderLeftColor]
      ];
      let hasBorder = false;
      let maxBorderRatio = 1.0;
      let borderColorStr = 'none';
      for (const [w, st, col] of sides) {
        if (w > 0 && st !== 'none') {
          const bc = parseColor(col);
          if (bc.a > 0) {
            hasBorder = true;
            borderColorStr = col;
            const comp = compositeOver(bc, parentBg);
            const r = contrast(comp, parentBg);
            if (r > maxBorderRatio) maxBorderRatio = r;
          }
        }
      }

      const hasBgImage = cs.backgroundImage && cs.backgroundImage !== 'none';
      if (!isFormControl && !hasBorder && elBgRaw.a === 0 && !hasBgImage) continue;
      if (isNativeCheckRadio && !hasBorder) continue;
      if (!isFormControl && hasBgImage && !hasBorder) continue;

      checked++;
      const ratio = Math.max(fillRatio, hasBorder ? maxBorderRatio : 1.0);
      if (ratio < threshold) {
        failures.push({
          selector: describeEl(el),
          ratio: Number(ratio.toFixed(2)),
          borderColor: borderColorStr,
          parentBg: `rgb(${parentBg.r}, ${parentBg.g}, ${parentBg.b})`
        });
      }
    }
    return { checked, failures };
  }, minRatio);

  if (result.failures.length > 0) {
    console.error(`[FAIL] ${label} non-text contrast: ${result.failures.length}/${result.checked} control(s) below ${minRatio}:1:`);
    for (const f of result.failures) {
      console.error(`  - ${f.selector}: ${f.ratio}:1 (border=${f.borderColor}, parent=${f.parentBg})`);
    }
    return result.failures.length;
  }
  console.log(`[PASS] ${label} non-text contrast: ${result.checked} control(s) >= ${minRatio}:1`);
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

  // 1. Applicant view (initial)
  totalViolations += await runAxe(page, 'job-application: Applicant View (initial)');
  totalViolations += await assertNonTextContrast(page, 'job-application: Applicant View (initial)');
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
  totalViolations += await assertNonTextContrast(page, 'job-application: Applicant View (cloned cards)');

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
  totalViolations += await assertNonTextContrast(page, 'job-application: Admin View');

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
} finally {
  await browser.close();
  server.close();
}

if (totalViolations > 0) {
  process.exit(1);
}
