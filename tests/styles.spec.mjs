import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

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

const { server, baseUrl } = await startStaticServer(rootDir);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--no-sandbox']
});

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  const cdnRequests = [];
  let stylesResponse = null;

  page.on('request', (req) => {
    if (req.url().includes('cdn.tailwindcss.com')) {
      cdnRequests.push(req.url());
    }
  });

  page.on('response', async (res) => {
    if (res.url().endsWith('/assets/styles.css')) {
      const body = await res.text().catch(() => '');
      stylesResponse = { status: res.status(), length: body.length };
    }
  });

  await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('header.top-bar');

  // 1. No Tailwind Play CDN requests and static stylesheet loaded
  assert.equal(cdnRequests.length, 0, `Unexpected request(s) to cdn.tailwindcss.com: ${cdnRequests.join(', ')}`);
  assert.ok(stylesResponse, 'Expected ./assets/styles.css to be requested');
  assert.equal(stylesResponse.status, 200, `Expected ./assets/styles.css HTTP 200, got ${stylesResponse.status}`);
  assert.ok(stylesResponse.length > 0, 'Expected ./assets/styles.css to be non-empty');
  console.log(`[PASS] Static stylesheet loaded (${stylesResponse.length} bytes), 0 cdn.tailwindcss.com requests`);

  // 2. Initial load computed styles
  const initialStyles = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    const header = getComputedStyle(document.querySelector('header.top-bar'));
    const tabApplicant = getComputedStyle(document.getElementById('tabApplicant'));
    const tabAdmin = getComputedStyle(document.getElementById('tabAdmin'));
    const main = getComputedStyle(document.querySelector('main'));
    return {
      bodyBg: body.backgroundColor,
      bodyPaddingBottom: body.paddingBottom,
      headerPosition: header.position,
      tabApplicantColor: tabApplicant.color,
      tabApplicantBg: tabApplicant.backgroundImage,
      tabAdminColor: tabAdmin.color,
      mainMaxWidth: main.maxWidth
    };
  });
  assert.equal(initialStyles.bodyBg, 'rgb(0, 0, 0)');
  assert.equal(initialStyles.bodyPaddingBottom, '96px');
  assert.equal(initialStyles.headerPosition, 'sticky');
  assert.equal(initialStyles.tabApplicantColor, 'rgb(0, 0, 0)');
  assert.match(initialStyles.tabApplicantBg, /linear-gradient/);
  assert.equal(initialStyles.tabAdminColor, 'rgb(156, 163, 175)');
  assert.equal(initialStyles.mainMaxWidth, '672px');
  console.log('[PASS] Initial load computed styles match Tailwind + inline cascade');

  // 3. National ID validation feedback (invalid & valid)
  await page.fill('#national_id', '19505050101234');
  await page.dispatchEvent('#national_id', 'input');
  const nidInvalid = await page.evaluate(() => {
    const cs = getComputedStyle(document.getElementById('nidFeedback'));
    return { display: cs.display, color: cs.color, bg: cs.backgroundColor, border: cs.borderColor };
  });
  assert.equal(nidInvalid.display, 'flex');
  assert.equal(nidInvalid.color, 'rgb(248, 113, 113)');
  assert.equal(nidInvalid.bg, 'rgba(239, 68, 68, 0.1)');
  assert.equal(nidInvalid.border, 'rgba(239, 68, 68, 0.3)');

  await page.fill('#national_id', '29505050101234');
  await page.dispatchEvent('#national_id', 'input');
  const nidValid = await page.evaluate(() => {
    const cs = getComputedStyle(document.getElementById('nidFeedback'));
    return { display: cs.display, color: cs.color, bg: cs.backgroundColor, border: cs.borderColor };
  });
  assert.equal(nidValid.display, 'flex');
  assert.equal(nidValid.color, 'rgb(52, 211, 153)');
  assert.equal(nidValid.bg, 'rgba(16, 185, 129, 0.1)');
  assert.equal(nidValid.border, 'rgba(16, 185, 129, 0.3)');
  console.log('[PASS] National ID validation computed styles verified');

  // 4. Carrier badges (Vodafone, Etisalat, Orange, WE)
  const expectedCarriers = [
    ['01012345678', 'rgb(248, 113, 113)', 'rgba(239, 68, 68, 0.2)', 'rgba(239, 68, 68, 0.3)'],
    ['01112345678', 'rgb(52, 211, 153)', 'rgba(16, 185, 129, 0.2)', 'rgba(16, 185, 129, 0.3)'],
    ['01212345678', 'rgb(251, 146, 60)', 'rgba(249, 115, 22, 0.2)', 'rgba(249, 115, 22, 0.3)'],
    ['01512345678', 'rgb(192, 132, 252)', 'rgba(168, 85, 247, 0.2)', 'rgba(168, 85, 247, 0.3)']
  ];
  for (const [phone, color, bg, border] of expectedCarriers) {
    await page.fill('#mobile_number', phone);
    await page.dispatchEvent('#mobile_number', 'input');
    const badge = await page.evaluate(() => {
      const cs = getComputedStyle(document.getElementById('carrierBadge'));
      return { display: cs.display, position: cs.position, color: cs.color, bg: cs.backgroundColor, border: cs.borderColor };
    });
    assert.equal(badge.display, 'block');
    assert.equal(badge.position, 'absolute');
    assert.equal(badge.color, color);
    assert.equal(badge.bg, bg);
    assert.equal(badge.border, border);
  }
  console.log('[PASS] Carrier badge computed styles verified (010/011/012/015)');

  // 5. Same-phone WhatsApp readonly class toggle (bg-white/5)
  await page.check('#samePhoneCheck');
  const whatsappState = await page.evaluate(() => {
    const el = document.getElementById('whatsapp_number');
    return { hasClass: el.classList.contains('bg-white/5'), readOnly: el.readOnly };
  });
  assert.equal(whatsappState.hasClass, true);
  assert.equal(whatsappState.readOnly, true);

  // 6. Cloned experience & reference cards
  await page.evaluate(() => {
    window.addExperienceCard();
    window.addReferenceCard();
  });
  const clonedStyles = await page.evaluate(() => {
    const expCards = document.querySelectorAll('.exp-card');
    const refCards = document.querySelectorAll('.ref-card');
    const expCs = getComputedStyle(expCards[expCards.length - 1]);
    const refCs = getComputedStyle(refCards[refCards.length - 1]);
    return {
      expCount: expCards.length,
      refCount: refCards.length,
      expBg: expCs.backgroundColor,
      expPadding: expCs.padding,
      expRadius: expCs.borderRadius,
      refBg: refCs.backgroundColor,
      refPadding: refCs.padding
    };
  });
  assert.equal(clonedStyles.expCount, 2);
  assert.equal(clonedStyles.refCount, 2);
  assert.equal(clonedStyles.expBg, 'rgb(23, 26, 34)');
  assert.equal(clonedStyles.expPadding, '16px');
  assert.equal(clonedStyles.expRadius, '12px');
  assert.equal(clonedStyles.refBg, 'rgb(23, 26, 34)');
  assert.equal(clonedStyles.refPadding, '16px');
  console.log('[PASS] Cloned experience and reference card computed styles verified');

  // 7. Admin tab switch
  await page.click('#tabAdmin');
  await page.waitForSelector('#adminView:not(.hidden)');
  await page.waitForFunction(() => {
    const tabAdmin = getComputedStyle(document.getElementById('tabAdmin'));
    const tabApplicant = getComputedStyle(document.getElementById('tabApplicant'));
    return tabAdmin.color === 'rgb(0, 0, 0)' && tabApplicant.color === 'rgb(156, 163, 175)';
  });
  const adminStyles = await page.evaluate(() => {
    const tabAdmin = getComputedStyle(document.getElementById('tabAdmin'));
    const tabApplicant = getComputedStyle(document.getElementById('tabApplicant'));
    const adminView = getComputedStyle(document.getElementById('adminView'));
    const applicantView = getComputedStyle(document.getElementById('applicantView'));
    return {
      tabAdminColor: tabAdmin.color,
      tabAdminBg: tabAdmin.backgroundImage,
      tabApplicantColor: tabApplicant.color,
      adminDisplay: adminView.display,
      applicantDisplay: applicantView.display
    };
  });
  assert.equal(adminStyles.tabAdminColor, 'rgb(0, 0, 0)');
  assert.match(adminStyles.tabAdminBg, /linear-gradient/);
  assert.equal(adminStyles.tabApplicantColor, 'rgb(156, 163, 175)');
  assert.equal(adminStyles.adminDisplay, 'block');
  assert.equal(adminStyles.applicantDisplay, 'none');
  console.log('[PASS] Admin tab switch computed styles verified');
} finally {
  await browser.close();
  server.close();
}
