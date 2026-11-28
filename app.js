(() => {
  'use strict';
  const E = globalThis.PreflightEngine;
  const cfg = globalThis.PREFLIGHT_CONFIG || {};
  const $ = (id) => document.getElementById(id);

  // Strict DOM construction via createElement + textContent.
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  const fillRows = (dl, list) => {
    if (!dl) return;
    dl.replaceChildren(...list.map(([label, value, tone]) => {
      const row = make('div');
      const ddCls = tone === 'bad' ? 'tone-bad' : tone === 'good' ? 'tone-good' : '';
      row.append(make('dt', '', label), make('dd', ddCls, String(value)));
      return row;
    }));
  };

  const SAMPLE_CSV_BAD = [
    'Handle,Title,Variant SKU,Variant Price,Notes',
    'desk-stand,Aluminum Desk Stand,SKU-100,29.99,Ships in box',
    'desk-stand,Aluminum Desk Stand Duplicate,SKU-100,29.99,=cmd|\' /C calc\'!A0',
    'cable-tray,Under Desk Tray,SKU-200,19.50',
    'wrist-rest,Walnut Wrist Rest,SKU-300,24.00,\uFF1DSUM(1,2)'
  ].join('\n');

  const SAMPLE_CSV_CLEAN = '\uFEFF' + [
    'Handle,Title,Variant SKU,Variant Price,Notes',
    'desk-stand,Aluminum Desk Stand,SKU-100,29.99,Ships in box',
    'cable-tray,Under Desk Tray,SKU-200,19.50,Powder coated steel',
    'wrist-rest,Walnut Wrist Rest,SKU-300,24.00,Oiled finish'
  ].join('\r\n') + '\r\n';

  const SAMPLE_DOCKER_BAD = [
    'services:',
    '  db:',
    '    image: postgres:latest',
    '    ports:',
    '      - "5432:5432"',
    '    environment:',
    '      POSTGRES_USER: app',
    '      POSTGRES_PASSWORD: supersecretpassword123',
    '  cache:',
    '    image: redis',
    '    ports:',
    '      - "0.0.0.0:6379:6379"',
    '    environment:',
    '      - REDIS_TOKEN=hardcoded_token_abc'
  ].join('\n');

  const SAMPLE_DOCKER_CLEAN = [
    'services:',
    '  db:',
    '    image: postgres:16.4-alpine',
    '    restart: unless-stopped',
    '    mem_limit: 512m',
    '    ports:',
    '      - "127.0.0.1:5432:5432"',
    '    environment:',
    '      POSTGRES_USER: app',
    '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}',
    '  cache:',
    '    image: redis:7.2-alpine',
    '    restart: unless-stopped',
    '    mem_limit: 256m',
    '    ports:',
    '      - "127.0.0.1:6379:6379"'
  ].join('\n');

  let latestCleanCsv = '';

  function renderFindingList(ul, items, emptyMessage) {
    if (!ul) return;
    if (!items || items.length === 0) {
      const li = make('li', 'finding-item finding-ok');
      li.append(make('span', 'finding-code', '[PASS]'), make('span', '', emptyMessage));
      ul.replaceChildren(li);
      return;
    }
    ul.replaceChildren(...items.map((item) => {
      const sev = item.severity || 'warning';
      const cls = sev === 'error' ? 'finding-item finding-error' : sev === 'warning' ? 'finding-item finding-warning' : 'finding-item';
      const li = make('li', cls);
      li.append(
        make('span', 'finding-code', `[${sev.toUpperCase()} ${item.code || ''}]`.trim()),
        make('span', '', item.message)
      );
      return li;
    }));
  }

  function runCsvValidation() {
    const raw = $('csv-input').value;
    const mode = $('csv-mode').value;
    const res = E.validateCsv(raw, { mode });
    latestCleanCsv = res.cleanCsv;

    const statusEl = $('csv-status');
    if (res.status === 'error') {
      statusEl.textContent = `Found ${res.issues.length} issue(s) requiring attention. Clean RFC 4180 export is ready with formulas neutralized.`;
      statusEl.className = 'status tone-bad';
    } else if (res.status === 'warning') {
      statusEl.textContent = `Validated with ${res.issues.length} warning(s). Clean RFC 4180 export is ready.`;
      statusEl.className = 'status';
    } else {
      statusEl.textContent = 'CSV passed all checks.';
      statusEl.className = 'status tone-good';
    }

    fillRows($('csv-summary'), [
      ['Preset', res.modeName || res.mode],
      ['UTF-8 BOM on input', res.hasBom ? 'Present' : 'Missing (added to export)', res.hasBom ? 'good' : ''],
      ['Total rows (including header)', res.totalRows],
      ['Expected columns', res.expectedColumns],
      ['Rows with mismatched columns', res.mismatchedRows.length, res.mismatchedRows.length > 0 ? 'bad' : 'good'],
      ['Dangerous formula cells neutralized', res.formulaCells.length, res.formulaCells.length > 0 ? 'bad' : 'good'],
      ['Duplicate Handle or SKU rows', res.duplicates.length, res.duplicates.length > 0 ? 'bad' : 'good']
    ]);

    renderFindingList($('csv-findings'), res.issues, 'No column drift, formula triggers or duplicate keys detected.');
  }

  function runDockerLint() {
    const raw = $('docker-input').value;
    const res = E.lintDockerCompose(raw);

    const statusEl = $('docker-status');
    if (res.status === 'error') {
      statusEl.textContent = `Blocked: ${res.findings.filter((f) => f.severity === 'error').length} high-risk issue(s) and ${res.findings.filter((f) => f.severity === 'warning').length} warning(s).`;
      statusEl.className = 'status tone-bad';
    } else if (res.status === 'warning') {
      statusEl.textContent = `Found ${res.findings.length} reliability warning(s).`;
      statusEl.className = 'status';
    } else {
      statusEl.textContent = 'All services passed security and reliability checks.';
      statusEl.className = 'status tone-good';
    }

    const errCount = res.findings.filter((f) => f.severity === 'error').length;
    const warnCount = res.findings.filter((f) => f.severity === 'warning').length;
    fillRows($('docker-summary'), [
      ['Services inspected', res.services.length],
      ['Security errors (ports / secrets)', errCount, errCount > 0 ? 'bad' : 'good'],
      ['Reliability warnings (tags / limits / restart)', warnCount, warnCount > 0 ? 'bad' : 'good']
    ]);

    renderFindingList($('docker-findings'), res.findings, 'No exposed database ports, hardcoded secrets, mutable tags or missing resource limits.');
  }

  function runCronEval() {
    const raw = $('cron-input').value;
    const res = E.parseCron(raw);
    const statusEl = $('cron-status');
    const errEl = $('cron-err');
    const expEl = $('cron-explanation');

    if (!res.valid) {
      $('cron-input').setAttribute('aria-invalid', 'true');
      errEl.textContent = res.error;
      statusEl.textContent = 'Invalid cron expression.';
      statusEl.className = 'status tone-bad';
      expEl.textContent = '';
      $('cron-fields').replaceChildren();
      renderFindingList($('cron-warnings'), [{ severity: 'error', code: 'INVALID_CRON', message: res.error }], '');
      $('cron-runs').replaceChildren();
      return;
    }

    $('cron-input').setAttribute('aria-invalid', 'false');
    errEl.textContent = '';
    expEl.textContent = res.explanation;

    if (res.status === 'warning') {
      statusEl.textContent = 'Valid cron syntax with operational warning(s).';
      statusEl.className = 'status';
    } else {
      statusEl.textContent = 'Valid 5-field cron schedule.';
      statusEl.className = 'status tone-good';
    }

    fillRows($('cron-fields'), [
      ['Minute (0 to 59)', res.fields.minute],
      ['Hour (0 to 23)', res.fields.hour],
      ['Day of month (1 to 31)', res.fields.dayOfMonth],
      ['Month (1 to 12)', res.fields.month],
      ['Day of week (0 to 6)', res.fields.dayOfWeek]
    ]);

    renderFindingList($('cron-warnings'), res.warnings, 'No high-frequency or day-of-week OR-logic warnings.');

    $('cron-runs').replaceChildren(...res.nextRuns.map((iso, idx) => {
      const li = make('li', 'run-item');
      li.append(make('span', '', `Run #${idx + 1}`), make('code', '', iso));
      return li;
    }));
  }

  function downloadBlob(filename, content, mime) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = make('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function validHttps(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      return u.protocol === 'https:' ? u.href : '';
    } catch {
      return '';
    }
  }

  // Config-driven checkout and crypto block: completely hidden when polarUrl, gumroadUrl, usdtBep20, usdtTrc20, contactEmail are empty.
  function renderPro() {
    const polar = validHttps(cfg.polarUrl);
    const gumroad = validHttps(cfg.gumroadUrl);
    const bep20 = String(cfg.usdtBep20 || '').trim();
    const trc20 = String(cfg.usdtTrc20 || '').trim();
    const email = String(cfg.contactEmail || '').trim();

    const proSection = $('pro');
    const navPro = $('nav-pro');
    const action = $('pro-action');
    const cryptoBox = $('pro-crypto');
    const priceEl = $('pro-price');

    const btns = [];
    if (polar) {
      const a = make('a', 'btn btn-main', 'Buy via Polar');
      Object.assign(a, { href: polar, target: '_blank', rel: 'noopener noreferrer' });
      btns.push(a);
    }
    if (gumroad) {
      const a = make('a', polar ? 'btn' : 'btn btn-main', 'Buy on Gumroad');
      Object.assign(a, { href: gumroad, target: '_blank', rel: 'noopener noreferrer' });
      btns.push(a);
    }
    action.replaceChildren(...btns);
    action.hidden = btns.length === 0;

    const hasWallet = Boolean(bep20 || trc20);
    if (hasWallet) {
      const rows = [make('p', '', 'Direct USDT transfer:')];
      for (const [net, addr] of [['USDT (BEP20)', bep20], ['USDT (TRC20)', trc20]]) {
        if (!addr) continue;
        const row = make('div', 'crypto-row');
        const copyBtn = make('button', 'btn', 'Copy address');
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(addr).then(() => { copyBtn.textContent = 'Copied'; }).catch(() => {});
          }
        });
        row.append(make('strong', '', `${net}:`), make('code', '', addr), copyBtn);
        rows.push(row);
      }
      if (email) rows.push(make('small', '', `Contact email: ${email}`));
      const payRow = make('div', 'btn-row');
      const payLink = make('a', 'btn btn-main', 'Pay $19 with USDT (Instant Auto-Download)');
      Object.assign(payLink, { href: 'https://pay.183-81-33-66.sslip.io/?sku=preflight-pro', target: '_blank', rel: 'noopener noreferrer' });
      payRow.append(payLink);
      rows.push(payRow);
      cryptoBox.replaceChildren(...rows);
      cryptoBox.hidden = false;
    } else if (email) {
      cryptoBox.replaceChildren(make('small', '', `Contact email: ${email}`));
      cryptoBox.hidden = false;
    } else {
      cryptoBox.replaceChildren();
      cryptoBox.hidden = true;
    }

    const anyConfigured = Boolean(polar || gumroad || hasWallet || email);
    if (proSection) proSection.hidden = !anyConfigured;
    if (navPro) navPro.hidden = !anyConfigured;

    const price = Number(cfg.proPriceUsd);
    if (priceEl) {
      const showPrice = anyConfigured && Number.isFinite(price) && price > 0;
      priceEl.hidden = !showPrice;
      priceEl.textContent = showPrice ? `$${price}` : '';
    }
  }

  function wireFileLoader(inputEl, targetTextarea, callback) {
    if (!inputEl) return;
    inputEl.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      file.text().then((txt) => {
        targetTextarea.value = txt;
        callback();
      }).catch(() => {});
    });
  }

  // Initial sample content
  $('csv-input').value = SAMPLE_CSV_BAD;
  $('docker-input').value = SAMPLE_DOCKER_BAD;

  // Event listeners
  $('csv-input').addEventListener('input', runCsvValidation);
  $('csv-mode').addEventListener('change', runCsvValidation);
  $('csv-run').addEventListener('click', runCsvValidation);
  $('csv-sample-bad').addEventListener('click', () => { $('csv-input').value = SAMPLE_CSV_BAD; runCsvValidation(); });
  $('csv-sample-clean').addEventListener('click', () => { $('csv-input').value = SAMPLE_CSV_CLEAN; runCsvValidation(); });
  $('csv-download').addEventListener('click', () => {
    if (!latestCleanCsv) runCsvValidation();
    downloadBlob(`preflight-cleaned-${new Date().toISOString().slice(0, 10)}.csv`, latestCleanCsv, 'text/csv;charset=utf-8');
  });
  wireFileLoader($('csv-file'), $('csv-input'), runCsvValidation);

  $('docker-input').addEventListener('input', runDockerLint);
  $('docker-run').addEventListener('click', runDockerLint);
  $('docker-sample-bad').addEventListener('click', () => { $('docker-input').value = SAMPLE_DOCKER_BAD; runDockerLint(); });
  $('docker-sample-clean').addEventListener('click', () => { $('docker-input').value = SAMPLE_DOCKER_CLEAN; runDockerLint(); });
  wireFileLoader($('docker-file'), $('docker-input'), runDockerLint);

  $('cron-input').addEventListener('input', runCronEval);
  $('cron-run').addEventListener('click', runCronEval);
  document.querySelectorAll('[data-cron]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('cron-input').value = btn.getAttribute('data-cron');
      runCronEval();
    });
  });

  renderPro();
  runCsvValidation();
  runDockerLint();
  runCronEval();
})();
