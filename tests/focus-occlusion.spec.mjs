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

async function sampleActiveElementOcclusion(page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) {
      return null;
    }

    const rect = active.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    const describe = (el) => {
      if (!el) return 'none';
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const name = el.getAttribute('name') ? `[name="${el.getAttribute('name')}"]` : '';
      const aria = el.getAttribute('aria-label') ? `[aria-label="${el.getAttribute('aria-label')}"]` : '';
      const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 32);
      return `${tag}${id}${name}${aria}${text ? ` "${text}"` : ''}`;
    };

    const labels = active.labels ? Array.from(active.labels) : [];
    const isSelfOrRelated = (el) =>
      el === active ||
      active.contains(el) ||
      el.contains(active) ||
      labels.some((lbl) => lbl === el || lbl.contains(el));

    let obscured = 0;
    let total = 0;
    let topBlocker = null;

    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        total++;
        const x = rect.left + ((c + 0.5) / 5) * rect.width;
        const y = rect.top + ((r + 0.5) / 5) * rect.height;
        if (x < 0 || x >= window.innerWidth || y < 0 || y >= window.innerHeight) {
          obscured++;
          if (!topBlocker) topBlocker = 'offscreen';
          continue;
        }
        const stack = document.elementsFromPoint(x, y);
        const top = stack[0];
        if (!top || !isSelfOrRelated(top)) {
          obscured++;
          if (!topBlocker && top) topBlocker = describe(top);
        }
      }
    }

    return {
      element: describe(active),
      obscured,
      total,
      rect: {
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        left: Math.round(rect.left),
        right: Math.round(rect.right)
      },
      topBlocker
    };
  });
}

async function auditFocusPass(page, label, maxSteps = 220) {
  const failures = [];
  const seenKeys = [];

  // Forward Tab pass
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  });

  for (let step = 1; step <= maxSteps; step++) {
    await page.keyboard.press('Tab');
    const sample = await sampleActiveElementOcclusion(page);
    if (!sample) continue;

    const key = `${sample.element}@${sample.rect.top}`;
    if (step > 5 && seenKeys[0] === key) {
      break;
    }
    seenKeys.push(key);

    if (sample.obscured === sample.total) {
      failures.push({ direction: 'Tab', step, ...sample });
    }
  }

  // Reverse Shift+Tab pass
  const reverseSteps = Math.min(maxSteps, Math.max(seenKeys.length, 40));
  for (let step = 1; step <= reverseSteps; step++) {
    await page.keyboard.press('Shift+Tab');
    const sample = await sampleActiveElementOcclusion(page);
    if (!sample) continue;

    if (sample.obscured === sample.total) {
      failures.push({ direction: 'Shift+Tab', step, ...sample });
    }
  }

  if (failures.length > 0) {
    console.error(`[FAIL] ${label}: ${failures.length} full focus occlusion(s) detected:`);
    for (const f of failures) {
      console.error(
        `  - ${f.direction} step ${f.step}: ${f.element} (${f.obscured}/${f.total} hidden) rect=${JSON.stringify(f.rect)} blocker=${f.topBlocker}`
      );
    }
  } else {
    console.log(`[PASS] ${label}: 0 full focus occlusions across ${seenKeys.length} forward + ${reverseSteps} reverse steps`);
  }

  return failures.length;
}

const { server, baseUrl } = await startStaticServer(rootDir);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--no-sandbox']
});

let totalFailures = 0;

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  // Block external fonts to avoid CI/sandbox network stalls
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());

  await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('header.top-bar', { timeout: 10000 });
  await page.waitForTimeout(200);

  // Verify dynamic scroll-padding tokens update across viewport resizes
  const desktopMetrics = await page.evaluate(() => {
    const htmlStyle = getComputedStyle(document.documentElement);
    const headerHeight = document.querySelector('header.top-bar')?.getBoundingClientRect().height || 0;
    return {
      scrollPaddingTop: parseFloat(htmlStyle.scrollPaddingTop),
      scrollPaddingBottom: parseFloat(htmlStyle.scrollPaddingBottom),
      rawTop: htmlStyle.scrollPaddingTop,
      headerHeight
    };
  });

  if (
    desktopMetrics.rawTop === 'auto' ||
    Number.isNaN(desktopMetrics.scrollPaddingTop) ||
    desktopMetrics.scrollPaddingTop < desktopMetrics.headerHeight
  ) {
    console.error('[FAIL] Desktop scroll-padding-top does not cover sticky header:', desktopMetrics);
    totalFailures++;
  } else {
    console.log(
      `[PASS] Desktop scroll-padding-top=${desktopMetrics.scrollPaddingTop}px (header=${Math.round(desktopMetrics.headerHeight)}px)`
    );
  }

  totalFailures += await auditFocusPass(page, 'job-application (1280x800)');

  // Resize to mobile 390x844 and verify ResizeObserver updates --header-offset
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);

  const mobileMetrics = await page.evaluate(() => {
    const htmlStyle = getComputedStyle(document.documentElement);
    const headerHeight = document.querySelector('header.top-bar')?.getBoundingClientRect().height || 0;
    return {
      scrollPaddingTop: parseFloat(htmlStyle.scrollPaddingTop),
      rawTop: htmlStyle.scrollPaddingTop,
      headerHeight
    };
  });

  if (
    mobileMetrics.rawTop === 'auto' ||
    Number.isNaN(mobileMetrics.scrollPaddingTop) ||
    mobileMetrics.scrollPaddingTop < mobileMetrics.headerHeight
  ) {
    console.error('[FAIL] Mobile scroll-padding-top does not cover sticky header:', mobileMetrics);
    totalFailures++;
  } else {
    console.log(
      `[PASS] Mobile scroll-padding-top=${mobileMetrics.scrollPaddingTop}px (header=${Math.round(mobileMetrics.headerHeight)}px)`
    );
  }

  totalFailures += await auditFocusPass(page, 'job-application (390x844)');
} finally {
  await browser.close();
  server.close();
}

if (totalFailures > 0) {
  process.exit(1);
}
