import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const here = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(here(p), 'utf8');
const E = createRequire(import.meta.url)('./engine.js');

test('engine.js exposes UMD window.PreflightEngine in browser globals and module.exports in CommonJS', () => {
  assert.equal(typeof E.validateCsv, 'function');
  assert.equal(typeof E.lintDockerCompose, 'function');
  assert.equal(typeof E.parseCron, 'function');
  assert.equal(typeof E.buildAuditReport, 'function');

  const browserCtx = { window: {} };
  browserCtx.globalThis = browserCtx.window;
  vm.runInNewContext(read('engine.js'), browserCtx);
  assert.equal(typeof browserCtx.window.PreflightEngine.validateCsv, 'function');
  assert.equal(typeof browserCtx.window.PreflightEngine.lintDockerCompose, 'function');
  assert.equal(typeof browserCtx.window.PreflightEngine.parseCron, 'function');
});

test('CSV validator detects UTF-8 BOM, line column drift, duplicate Handle/SKU and ASCII + fullwidth formula triggers', () => {
  const raw = [
    'Handle,Title,Variant SKU,Variant Price',
    'stand-a,Desk Stand,SKU-1,25.00',
    'stand-a,Duplicate Desk Stand,SKU-1,25.00',
    'stand-b,Short Row,SKU-2',
    'stand-c,"Quoted, Title",SKU-3,=HYPERLINK("http://bad")',
    'stand-d,Fullwidth Plus,SKU-4,\uFF0B100',
    'stand-e,Fullwidth Minus,SKU-5,\uFF0D200',
    'stand-f,Fullwidth At,SKU-6,\uFF20SUM(A1)',
    'stand-g,Fullwidth Equals,SKU-7,\uFF1D1+1',
    'stand-h,Ascii Plus,SKU-8,+1+1',
    'stand-i,Ascii Minus,SKU-9,-2+3',
    'stand-j,Ascii At,SKU-10,@A1'
  ].join('\n');

  const res = E.validateCsv(raw, { mode: 'shopify' });
  assert.equal(res.hasBom, false);
  assert.equal(res.expectedColumns, 4);
  assert.equal(res.mismatchedRows.length, 1);
  assert.equal(res.mismatchedRows[0].line, 4);
  assert.equal(res.mismatchedRows[0].expected, 4);
  assert.equal(res.mismatchedRows[0].actual, 3);

  assert.equal(res.formulaCells.length, 8);
  const triggers = res.formulaCells.map((f) => f.triggerCode);
  assert.deepEqual(triggers, [
    'U+003D', // =
    'U+FF0B', // ＋
    'U+FF0D', // －
    'U+FF20', // ＠
    'U+FF1D', // ＝
    'U+002B', // +
    'U+002D', // -
    'U+0040'  // @
  ]);

  assert.ok(res.duplicates.length >= 1);
  assert.ok(res.cleanCsv.startsWith('\uFEFFHandle,Title,Variant SKU,Variant Price\r\n'));
  assert.ok(res.cleanCsv.endsWith('\r\n'));
  assert.ok(res.cleanCsv.includes('"\'=HYPERLINK(""http://bad"")"'));
  assert.ok(res.cleanCsv.includes("'\uFF0B100"));
  assert.ok(res.cleanCsv.includes("'\uFF0D200"));
  assert.ok(res.cleanCsv.includes("'\uFF20SUM(A1)"));
  assert.ok(res.cleanCsv.includes("'\uFF1D1+1"));
  assert.ok(res.cleanCsv.includes("'+1+1"));
  assert.ok(res.cleanCsv.includes("'-2+3"));
  assert.ok(res.cleanCsv.includes("'@A1"));
});

test('CSV validator supports WooCommerce and Generic presets and passes clean BOM CSV with 0 errors', () => {
  const cleanWoo = '\uFEFF' + [
    'ID,SKU,Name,Regular price',
    '101,WOO-1,Ceramic Planter,18.00',
    '102,WOO-2,Drainage Tray,6.50'
  ].join('\r\n') + '\r\n';

  const res = E.validateCsv(cleanWoo, { mode: 'woocommerce' });
  assert.equal(res.hasBom, true);
  assert.equal(res.status, 'ok');
  assert.equal(res.issues.length, 0);

  const genericRes = E.validateCsv('\uFEFFcolA,colB\r\n1,2\r\n', { mode: 'generic' });
  assert.equal(genericRes.status, 'ok');
  assert.equal(genericRes.issues.length, 0);
});

test('Docker Compose linter flags 0.0.0.0 DB ports (MySQL/Postgres/Redis/Mongo), :latest, missing restart, missing memory limit and hardcoded secrets', () => {
  const badYaml = [
    'services:',
    '  mysql_db:',
    '    image: mysql:latest',
    '    ports:',
    '      - "3306:3306"',
    '    environment:',
    '      MYSQL_ROOT_PASSWORD: plain_root_password',
    '  pg_db:',
    '    image: postgres',
    '    ports:',
    '      - "0.0.0.0:5432:5432"',
    '    environment:',
    '      - POSTGRES_PASSWORD=my_secret_pg',
    '  redis_cache:',
    '    image: redis:7.2',
    '    ports:',
    '      - "6379:6379"',
    '    environment:',
    '      REDIS_TOKEN: hardcoded_token',
    '  mongo_store:',
    '    image: mongo:7.0',
    '    ports:',
    '      - "27017:27017"',
    '    environment:',
    '      MONGO_API_KEY: "ak_live_123456"'
  ].join('\n');

  const res = E.lintDockerCompose(badYaml);
  assert.equal(res.status, 'error');
  assert.equal(res.services.length, 4);

  const codes = res.findings.map((f) => `${f.service}:${f.code}`);
  // All 4 DB ports exposed on 0.0.0.0
  assert.ok(codes.includes('mysql_db:PUBLIC_DB_PORT'));
  assert.ok(codes.includes('pg_db:PUBLIC_DB_PORT'));
  assert.ok(codes.includes('redis_cache:PUBLIC_DB_PORT'));
  assert.ok(codes.includes('mongo_store:PUBLIC_DB_PORT'));

  // :latest explicit and implicit
  assert.ok(codes.includes('mysql_db:UNPINNED_IMAGE_TAG'));
  assert.ok(codes.includes('pg_db:UNPINNED_IMAGE_TAG'));
  assert.ok(!codes.includes('redis_cache:UNPINNED_IMAGE_TAG'));

  // Missing restart & mem_limit
  for (const svc of ['mysql_db', 'pg_db', 'redis_cache', 'mongo_store']) {
    assert.ok(codes.includes(`${svc}:MISSING_RESTART_POLICY`));
    assert.ok(codes.includes(`${svc}:MISSING_MEMORY_LIMIT`));
    assert.ok(codes.includes(`${svc}:HARDCODED_SECRET`));
  }
});

test('Docker Compose linter passes hardened Compose with 127.0.0.1 bindings, pinned tags, restart, memory limits and ${VAR} interpolation', () => {
  const cleanYaml = [
    'services:',
    '  db:',
    '    image: postgres:16.4-alpine',
    '    restart: unless-stopped',
    '    mem_limit: 512m',
    '    ports:',
    '      - "127.0.0.1:5432:5432"',
    '    environment:',
    '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}',
    '  worker:',
    '    image: ghcr.io/org/worker:1.4.2',
    '    deploy:',
    '      restart_policy:',
    '        condition: on-failure',
    '      resources:',
    '        limits:',
    '          memory: 256M',
    '    environment:',
    '      - API_TOKEN=${API_TOKEN:-}'
  ].join('\n');

  const res = E.lintDockerCompose(cleanYaml);
  assert.equal(res.status, 'ok');
  assert.equal(res.findings.length, 0);
});

test('Cron parser validates 5-field expressions, computes exact next 5 UTC runs and warns on * * * * *', () => {
  const refDate = new Date('2026-11-28T04:00:00Z');

  const everyMin = E.parseCron('* * * * *', { fromDate: refDate });
  assert.equal(everyMin.valid, true);
  assert.equal(everyMin.status, 'warning');
  assert.ok(everyMin.warnings.some((w) => w.code === 'EVERY_MINUTE_RUN'));
  assert.deepEqual(everyMin.nextRuns, [
    '2026-11-28T04:01:00Z',
    '2026-11-28T04:02:00Z',
    '2026-11-28T04:03:00Z',
    '2026-11-28T04:04:00Z',
    '2026-11-28T04:05:00Z'
  ]);

  const stepped = E.parseCron('*/15 4 * * *', { fromDate: refDate });
  assert.equal(stepped.valid, true);
  assert.deepEqual(stepped.nextRuns, [
    '2026-11-28T04:15:00Z',
    '2026-11-28T04:30:00Z',
    '2026-11-28T04:45:00Z',
    '2026-11-29T04:00:00Z',
    '2026-11-29T04:15:00Z'
  ]);

  // Invalid field counts or out-of-range values
  assert.equal(E.parseCron('* * * *').valid, false);
  assert.equal(E.parseCron('* * * * * *').valid, false);
  assert.equal(E.parseCron('60 * * * *').valid, false);
  assert.equal(E.parseCron('* 25 * * *').valid, false);
  assert.equal(E.parseCron('0 0 30 2 *', { fromDate: refDate }).valid, false);
});

test('buildAuditReport generates structured JSON and Markdown reports across all 3 tools', () => {
  const rep = E.buildAuditReport({
    timestamp: '2026-11-28T04:00:00Z',
    csvMode: 'shopify',
    csvText: '\uFEFFHandle,Title,SKU\r\ndesk,Desk,S1\r\n',
    dockerText: 'services:\n  app:\n    image: node:20-alpine\n    restart: always\n    mem_limit: 256m\n',
    cronExpr: '0 3 * * *',
    fromDate: '2026-11-28T00:00:00Z'
  });

  assert.equal(rep.json.summary.csvStatus, 'ok');
  assert.equal(rep.json.summary.dockerStatus, 'ok');
  assert.equal(rep.json.summary.cronValid, true);
  assert.ok(rep.markdown.includes('# Preflight Fixer Audit Report'));
  assert.ok(rep.markdown.includes('2026-11-28T03:00:00Z'));
});

test('config.js ships empty by default and hides checkout/wallet UI when empty', () => {
  const ctx = {};
  vm.runInNewContext(read('config.js'), ctx);
  const cfg = ctx.PREFLIGHT_CONFIG;
  assert.equal(cfg.polarUrl, '');
  assert.equal(cfg.gumroadUrl, '');
  assert.equal(cfg.usdtBep20, '');
  assert.equal(cfg.usdtTrc20, '');
  assert.equal(cfg.contactEmail, '');

  const indexHtml = read('index.html');
  assert.ok(/<section[^>]+id="pro"[^>]+hidden/.test(indexHtml), '#pro section must be hidden by default in index.html');
  assert.ok(/<div[^>]+id="pro-action"[^>]+hidden/.test(indexHtml), '#pro-action must be hidden by default');
  assert.ok(/<div[^>]+id="pro-crypto"[^>]+hidden/.test(indexHtml), '#pro-crypto must be hidden by default');
});

test('zero innerHTML/HTML sinks and strict anti-slop copy and mobile layout rules across all files', () => {
  for (const jsFile of ['engine.js', 'app.js', 'config.js']) {
    const code = read(jsFile);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(code), `${jsFile} must not use HTML sinks`);
  }

  const css = read('style.css');
  assert.ok(css.includes('min-height: 44px') && css.includes('min-height: 46px'), 'buttons and inputs must meet >=44px tap target');
  assert.ok(css.includes('overflow-x: hidden'), 'body prevents horizontal overflow');
  assert.ok(!/#6366f1|#a855f7|purple/i.test(css), 'no purple gradient colors');

  const strip = (s) => s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '');
  const BANNED = /game-changer|seamless|revolutionary|unlock|elevate|delve|tapestry|beacon|testament|landscape|moreover|furthermore|hoàn hảo|đột phá|nâng tầm|tối ưu vượt trội|liền mạch|đa chiều|AI Powered|Trusted by|example\.com|utm_source=|\[Your Name\]|paste_token_here|guaranteed income|get rich|100%|#6366f1|#a855f7|purple/i;

  for (const file of ['index.html', 'README.md']) {
    const raw = read(file);
    const text = file.endsWith('.html') ? strip(raw) : raw;
    const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
    assert.ok(!BANNED.test(text), `banned phrase in ${file}: ${text.match(BANNED)}`);
    assert.ok(!/—|--(?!>)|\S[ \t]-[ \t]\S|\.{3}\s*$|…/m.test(prose.replace(/<!--[\s\S]*?-->/g, '')), `dash or ellipsis rule in ${file}`);
    assert.ok(!/<(h1|h2|button)[^>]*>[^<]*\p{Extended_Pictographic}/u.test(raw), `emoji in h1/h2/button in ${file}`);
  }
});
