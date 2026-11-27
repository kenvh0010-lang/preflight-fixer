/* Preflight Fixer core engine.
   Browser: window.PreflightEngine (or globalThis.PreflightEngine).
   Node: module.exports.
   Runs 100% locally with zero network calls. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PreflightEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FORMULA_RE = /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;

  const CSV_MODES = Object.freeze({
    shopify: Object.freeze({
      name: 'Shopify Products CSV',
      keyHeaders: ['handle', 'variant sku', 'sku'],
      requiredAny: [['handle', 'title']]
    }),
    woocommerce: Object.freeze({
      name: 'WooCommerce Products CSV',
      keyHeaders: ['sku', 'id'],
      requiredAny: [['sku', 'name']]
    }),
    generic: Object.freeze({
      name: 'Generic RFC 4180 CSV',
      keyHeaders: ['handle', 'sku', 'variant sku', 'id'],
      requiredAny: []
    })
  });

  // RFC 4180 state-machine CSV parser with BOM detection and line tracking.
  function parseCsvRaw(rawText, delimiter) {
    const input = typeof rawText === 'string' ? rawText : String(rawText ?? '');
    const hasBom = input.charCodeAt(0) === 0xFEFF;
    const text = hasBom ? input.slice(1) : input;
    const delim = delimiter || ',';

    const rows = [];
    const quoteIssues = [];
    let currentRow = [];
    let currentLine = 1;
    let rowStartLine = 1;
    let field = '';
    let inQuotes = false;
    let fieldStartedWithQuote = false;
    let afterClosingQuote = false;

    if (text.length === 0) {
      return { hasBom, rows: [], quoteIssues: [] };
    }

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];

      if (inQuotes) {
        if (ch === '"') {
          if (next === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
            afterClosingQuote = true;
          }
        } else {
          if (ch === '\r' && next === '\n') {
            field += '\r\n';
            currentLine++;
            i++;
          } else if (ch === '\n' || ch === '\r') {
            field += ch;
            currentLine++;
          } else {
            field += ch;
          }
        }
        continue;
      }

      if (ch === '"' && field.length === 0 && !fieldStartedWithQuote) {
        inQuotes = true;
        fieldStartedWithQuote = true;
        afterClosingQuote = false;
        continue;
      }

      if (ch === delim) {
        currentRow.push(field);
        field = '';
        fieldStartedWithQuote = false;
        afterClosingQuote = false;
        continue;
      }

      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && next === '\n') i++;
        currentRow.push(field);
        rows.push({ line: rowStartLine, cells: currentRow });
        currentRow = [];
        field = '';
        fieldStartedWithQuote = false;
        afterClosingQuote = false;
        currentLine++;
        rowStartLine = currentLine;
        continue;
      }

      if (afterClosingQuote) {
        quoteIssues.push({
          line: currentLine,
          col: currentRow.length + 1,
          code: 'UNESCAPED_QUOTE_TAIL',
          severity: 'warning',
          message: `Line ${currentLine}, column ${currentRow.length + 1}: extra characters after closing quote.`
        });
        afterClosingQuote = false;
      } else if (ch === '"') {
        quoteIssues.push({
          line: currentLine,
          col: currentRow.length + 1,
          code: 'UNESCAPED_QUOTE',
          severity: 'warning',
          message: `Line ${currentLine}, column ${currentRow.length + 1}: unescaped quote inside unquoted field.`
        });
      }

      field += ch;
    }

    if (inQuotes) {
      quoteIssues.push({
        line: rowStartLine,
        col: currentRow.length + 1,
        code: 'UNCLOSED_QUOTE',
        severity: 'error',
        message: `Line ${rowStartLine}, column ${currentRow.length + 1}: unclosed double quote reached end of file.`
      });
    }

    if (field.length > 0 || currentRow.length > 0) {
      currentRow.push(field);
      rows.push({ line: rowStartLine, cells: currentRow });
    }

    return { hasBom, rows, quoteIssues };
  }

  function sanitizeCsvCell(val, neutralizeFormulas) {
    const s = val === null || val === undefined ? '' : String(val);
    if (neutralizeFormulas !== false && FORMULA_RE.test(s)) {
      return "'" + s;
    }
    return s;
  }

  function encodeRfc4180Cell(val, neutralizeFormulas) {
    const s = sanitizeCsvCell(val, neutralizeFormulas);
    if (/[",\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function formatRfc4180Csv(matrix, options) {
    const opts = options || {};
    const includeBom = opts.includeBom !== false;
    const neutralizeFormulas = opts.neutralizeFormulas !== false;
    const rows = Array.isArray(matrix) ? matrix : [];
    const body = rows
      .map((r) => (Array.isArray(r) ? r : []).map((c) => encodeRfc4180Cell(c, neutralizeFormulas)).join(','))
      .join('\r\n');
    return (includeBom ? '\uFEFF' : '') + body + (rows.length ? '\r\n' : '');
  }

  function validateCsv(rawText, options) {
    const opts = options || {};
    const modeKey = CSV_MODES[opts.mode] ? opts.mode : 'shopify';
    const mode = CSV_MODES[modeKey];
    const padMissing = opts.padMissing !== false;
    const neutralizeFormulas = opts.neutralizeFormulas !== false;
    const parsed = parseCsvRaw(rawText, opts.delimiter || ',');
    const issues = [...parsed.quoteIssues];

    if (parsed.rows.length === 0) {
      issues.push({
        line: 1,
        col: 1,
        code: 'EMPTY_CSV',
        severity: 'error',
        message: 'CSV input is empty.'
      });
      return {
        mode: modeKey,
        hasBom: parsed.hasBom,
        totalRows: 0,
        dataRows: 0,
        expectedColumns: 0,
        headers: [],
        mismatchedRows: [],
        formulaCells: [],
        duplicates: [],
        issues,
        cleanCsv: '\uFEFF',
        status: 'error'
      };
    }

    if (!parsed.hasBom) {
      issues.push({
        line: 1,
        col: 1,
        code: 'MISSING_UTF8_BOM',
        severity: 'info',
        message: 'Input did not start with UTF-8 BOM (\\uFEFF). Clean export adds UTF-8 BOM for spreadsheet compatibility.'
      });
    }

    const headerRow = parsed.rows[0];
    const headers = headerRow.cells.map((h) => h.trim());
    const expectedColumns = headers.length;
    const lowerHeaders = headers.map((h) => h.toLowerCase());

    for (const group of mode.requiredAny) {
      const found = group.some((name) => lowerHeaders.includes(name));
      if (!found) {
        issues.push({
          line: headerRow.line,
          col: 1,
          code: 'MISSING_MODE_HEADER',
          severity: 'warning',
          message: `Line ${headerRow.line}: ${mode.name} expects at least one header from [${group.join(', ')}].`
        });
      }
    }

    const mismatchedRows = [];
    const formulaCells = [];
    const keyIndices = [];
    lowerHeaders.forEach((h, idx) => {
      if (
        h === 'handle' ||
        h === 'url handle' ||
        h === 'sku' ||
        h === 'variant sku' ||
        (modeKey === 'woocommerce' && h === 'id')
      ) {
        keyIndices.push({ index: idx, name: headers[idx] || h, lower: h });
      }
    });

    const seenKeys = new Map();
    const seenHandleSku = new Set();
    const handleIdx = lowerHeaders.findIndex((h) => h === 'handle' || h === 'url handle');
    const skuIdx = lowerHeaders.findIndex((h) => h === 'sku' || h === 'variant sku');
    const duplicates = [];
    const normalizedMatrix = [];

    for (let rIdx = 0; rIdx < parsed.rows.length; rIdx++) {
      const rowObj = parsed.rows[rIdx];
      const cells = [...rowObj.cells];

      if (rIdx > 0 && cells.length !== expectedColumns) {
        const detail = {
          rowNumber: rIdx + 1,
          line: rowObj.line,
          expected: expectedColumns,
          actual: cells.length
        };
        mismatchedRows.push(detail);
        issues.push({
          line: rowObj.line,
          col: Math.min(cells.length, expectedColumns) + 1,
          code: 'COLUMN_COUNT_MISMATCH',
          severity: 'error',
          message: `Line ${rowObj.line} (row ${rIdx + 1}): expected ${expectedColumns} columns, found ${cells.length}.`
        });
      }

      for (let cIdx = 0; cIdx < cells.length; cIdx++) {
        const val = cells[cIdx];
        if (FORMULA_RE.test(val)) {
          const trigger = val[0];
          const codePoint = 'U+' + trigger.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
          const cellIssue = {
            rowNumber: rIdx + 1,
            line: rowObj.line,
            col: cIdx + 1,
            header: headers[cIdx] || `Column ${cIdx + 1}`,
            value: val,
            triggerCode: codePoint
          };
          formulaCells.push(cellIssue);
          issues.push({
            line: rowObj.line,
            col: cIdx + 1,
            code: 'FORMULA_INJECTION',
            severity: 'error',
            message: `Line ${rowObj.line}, column ${cIdx + 1} (${cellIssue.header}): dangerous formula prefix (${codePoint}) in "${val.slice(0, 32)}".`
          });
        }
      }

      if (rIdx > 0) {
        // Check duplicate SKU / Handle rules
        for (const k of keyIndices) {
          const rawVal = (cells[k.index] || '').trim();
          if (!rawVal) continue;
          const isHandle = k.lower === 'handle' || k.lower === 'url handle';
          // In Shopify multi-variant CSVs, a Handle can repeat on consecutive rows when each variant has a distinct SKU.
          // Flag duplicate SKUs always; flag duplicate Handles when the SKU is also identical or missing.
          if (isHandle && skuIdx !== -1) {
            const rowSku = (cells[skuIdx] || '').trim();
            const pairKey = `${rawVal.toLowerCase()}::${rowSku.toLowerCase()}`;
            if (seenHandleSku.has(pairKey)) {
              const firstLine = seenKeys.get(`handle::${rawVal.toLowerCase()}`) || rowObj.line;
              const dup = {
                column: k.name,
                value: rawVal,
                firstLine,
                duplicateLine: rowObj.line,
                rowNumber: rIdx + 1
              };
              duplicates.push(dup);
              issues.push({
                line: rowObj.line,
                col: k.index + 1,
                code: 'DUPLICATE_KEY',
                severity: 'warning',
                message: `Line ${rowObj.line}: duplicate ${k.name} "${rawVal}" with identical or empty SKU (first seen on line ${firstLine}).`
              });
            } else {
              seenHandleSku.add(pairKey);
              if (!seenKeys.has(`handle::${rawVal.toLowerCase()}`)) {
                seenKeys.set(`handle::${rawVal.toLowerCase()}`, rowObj.line);
              }
            }
          } else {
            const mapKey = `${k.lower}::${rawVal.toLowerCase()}`;
            if (seenKeys.has(mapKey)) {
              const firstLine = seenKeys.get(mapKey);
              const dup = {
                column: k.name,
                value: rawVal,
                firstLine,
                duplicateLine: rowObj.line,
                rowNumber: rIdx + 1
              };
              duplicates.push(dup);
              issues.push({
                line: rowObj.line,
                col: k.index + 1,
                code: 'DUPLICATE_KEY',
                severity: 'warning',
                message: `Line ${rowObj.line}: duplicate ${k.name} "${rawVal}" (first seen on line ${firstLine}).`
              });
            } else {
              seenKeys.set(mapKey, rowObj.line);
            }
          }
        }
      }

      if (padMissing && rIdx > 0 && cells.length < expectedColumns) {
        while (cells.length < expectedColumns) cells.push('');
      }
      normalizedMatrix.push(cells);
    }

    const cleanCsv = formatRfc4180Csv(normalizedMatrix, {
      includeBom: true,
      neutralizeFormulas
    });

    const hasError = issues.some((i) => i.severity === 'error');
    const hasWarn = issues.some((i) => i.severity === 'warning');

    return {
      mode: modeKey,
      modeName: mode.name,
      hasBom: parsed.hasBom,
      totalRows: parsed.rows.length,
      dataRows: Math.max(0, parsed.rows.length - 1),
      expectedColumns,
      headers,
      mismatchedRows,
      formulaCells,
      duplicates,
      issues,
      cleanCsv,
      status: hasError ? 'error' : hasWarn ? 'warning' : 'ok'
    };
  }

  // --- 2. Docker Compose Security & Reliability Linter ---

  const DB_PORTS = Object.freeze({
    3306: 'MySQL',
    5432: 'PostgreSQL',
    6379: 'Redis',
    27017: 'MongoDB'
  });

  const DB_IMAGE_RE = /\b(mysql|mariadb|postgres|postgresql|postgis|redis|valkey|mongo|mongodb)\b/i;
  const SECRET_KEY_RE = /(?:^|[_-])(PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH_TOKEN|CLIENT_SECRET|DB_PASS|ROOT_PASSWORD)(?:$|[_-])/i;

  function stripYamlComment(line) {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
      else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
        return line.slice(0, i);
      }
    }
    return line;
  }

  function unquoteYaml(s) {
    const t = s.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      return t.slice(1, -1);
    }
    return t;
  }

  function isInterpolatedOrEmpty(val) {
    const v = unquoteYaml(val).trim();
    if (!v || v === '~' || v === 'null') return true;
    // Pure ${VAR} or $VAR reference or Docker secret file path (/run/secrets/...)
    if (/^\$\{[A-Za-z_][A-Za-z0-9_]*(?:(?::-|-|\?|:)[^{}]*)?\}$/.test(v)) return true;
    if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return true;
    if (v.startsWith('/run/secrets/')) return true;
    return false;
  }

  function inspectPortBinding(rawPort, serviceName, serviceImage, lineNo) {
    const cleaned = unquoteYaml(rawPort).trim();
    if (!cleaned) return null;

    // Handle short syntax: [host_ip:]host_port:container_port[/protocol] or single port
    const withoutProto = cleaned.split('/')[0];
    const parts = withoutProto.split(':');
    let hostIp = '';
    let hostPort = '';
    let containerPort = '';

    if (parts.length === 1) {
      containerPort = parts[0];
      hostPort = parts[0];
      hostIp = '0.0.0.0';
    } else if (parts.length === 2) {
      hostIp = '0.0.0.0';
      hostPort = parts[0];
      containerPort = parts[1];
    } else {
      hostIp = parts.slice(0, parts.length - 2).join(':').replace(/^\[|\]$/g, '');
      hostPort = parts[parts.length - 2];
      containerPort = parts[parts.length - 1];
    }

    const cPortNum = Number(String(containerPort).split('-')[0]);
    const hPortNum = Number(String(hostPort).split('-')[0]);
    const dbByPort = DB_PORTS[cPortNum] || DB_PORTS[hPortNum] || null;
    const dbByImage = DB_IMAGE_RE.test(`${serviceName} ${serviceImage || ''}`)
      ? (serviceImage || serviceName)
      : null;

    const isLoopback = hostIp === '127.0.0.1' || hostIp === 'localhost' || hostIp === '::1';
    if (!isLoopback && (dbByPort || dbByImage)) {
      const dbLabel = dbByPort || `database service (${dbByImage})`;
      const portShown = cPortNum || hPortNum || cleaned;
      return {
        line: lineNo,
        service: serviceName,
        code: 'PUBLIC_DB_PORT',
        severity: 'error',
        message: `Line ${lineNo} (${serviceName}): ${dbLabel} port ${portShown} is bound to ${hostIp || '0.0.0.0'} (all interfaces). Bind to 127.0.0.1:${hostPort || portShown}:${containerPort || portShown} or keep it on an internal network.`
      };
    }
    return null;
  }

  function lintDockerCompose(rawYaml) {
    const text = typeof rawYaml === 'string' ? rawYaml : String(rawYaml ?? '');
    const rawLines = text.split(/\r?\n/);
    const findings = [];

    if (!text.trim()) {
      findings.push({
        line: 1,
        service: 'global',
        code: 'EMPTY_COMPOSE',
        severity: 'error',
        message: 'Docker Compose input is empty.'
      });
      return { services: [], findings, status: 'error' };
    }

    const services = new Map();
    let inServices = false;
    let servicesIndent = -1;
    let currentService = null;
    let serviceIndent = -1;
    let currentSection = null;
    let sectionIndent = -1;

    for (let idx = 0; idx < rawLines.length; idx++) {
      const lineNo = idx + 1;
      const rawLine = rawLines[idx];

      if (/\t/.test(rawLine.match(/^\s*/)[0])) {
        findings.push({
          line: lineNo,
          service: currentService ? currentService.name : 'global',
          code: 'YAML_TAB_INDENT',
          severity: 'error',
          message: `Line ${lineNo}: YAML forbids tab characters for indentation. Replace tabs with spaces.`
        });
      }

      const stripped = stripYamlComment(rawLine);
      if (!stripped.trim()) continue;

      const indent = stripped.match(/^\s*/)[0].replace(/\t/g, '  ').length;
      const trimmed = stripped.trim();

      if (/^services\s*:\s*$/.test(trimmed)) {
        inServices = true;
        servicesIndent = indent;
        currentService = null;
        currentSection = null;
        continue;
      }

      if (inServices && indent <= servicesIndent && /^[A-Za-z0-9_.-]+\s*:/.test(trimmed)) {
        // Left the services block for another top-level key (networks, volumes, configs, secrets)
        inServices = false;
        currentService = null;
        currentSection = null;
        continue;
      }

      if (!inServices) continue;

      // Detect service header under services:
      if (
        (serviceIndent === -1 && indent > servicesIndent && /^[A-Za-z0-9_.-]+\s*:\s*$/.test(trimmed)) ||
        (serviceIndent !== -1 && indent === serviceIndent && /^[A-Za-z0-9_.-]+\s*:\s*$/.test(trimmed))
      ) {
        if (serviceIndent === -1) serviceIndent = indent;
        const svcName = trimmed.replace(/\s*:\s*$/, '');
        currentService = {
          name: svcName,
          line: lineNo,
          image: '',
          imageLine: lineNo,
          hasBuild: false,
          restart: '',
          hasRestartPolicy: false,
          hasMemLimit: false,
          ports: [],
          envSecrets: []
        };
        services.set(svcName, currentService);
        currentSection = null;
        sectionIndent = -1;
        continue;
      }

      if (!currentService) continue;

      if (sectionIndent !== -1 && indent <= sectionIndent && !trimmed.startsWith('-')) {
        currentSection = null;
        sectionIndent = -1;
      }

      // Property under service
      const kvMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (kvMatch && indent > serviceIndent) {
        const key = kvMatch[1];
        const val = kvMatch[2].trim();

        if (indent === serviceIndent + 2 || sectionIndent === -1) {
          if (key === 'image') {
            currentService.image = unquoteYaml(val);
            currentService.imageLine = lineNo;
          } else if (key === 'build') {
            currentService.hasBuild = true;
          } else if (key === 'restart') {
            currentService.restart = unquoteYaml(val);
            if (currentService.restart && currentService.restart !== 'no') {
              currentService.hasRestartPolicy = true;
            }
          } else if (key === 'mem_limit' || key === 'memswap_limit') {
            if (val) currentService.hasMemLimit = true;
          } else if (key === 'ports' || key === 'environment' || key === 'deploy') {
            currentSection = key;
            sectionIndent = indent;
            if (key === 'ports' && val.startsWith('[')) {
              const items = val.replace(/^\[|\]$/g, '').split(',');
              for (const item of items) {
                if (item.trim()) currentService.ports.push({ raw: item.trim(), line: lineNo });
              }
            }
            continue;
          }
        }

        if (currentSection === 'deploy') {
          if (key === 'memory' && val) {
            currentService.hasMemLimit = true;
          }
          if (key === 'restart_policy') {
            currentService.hasRestartPolicy = true;
          }
          if (key === 'condition' && val && val !== 'none') {
            currentService.hasRestartPolicy = true;
          }
        }

        if (currentSection === 'environment') {
          if (SECRET_KEY_RE.test(key) && !isInterpolatedOrEmpty(val)) {
            currentService.envSecrets.push({ key, line: lineNo });
          }
        }
      }

      // List item inside ports or environment
      if (trimmed.startsWith('-')) {
        const itemBody = trimmed.replace(/^-\s*/, '').trim();
        if (currentSection === 'ports') {
          if (/^target\s*:/.test(itemBody) || /^published\s*:/.test(itemBody) || /^host_ip\s*:/.test(itemBody)) {
            currentService.ports.push({ raw: itemBody, line: lineNo, longSyntax: true });
          } else if (itemBody) {
            currentService.ports.push({ raw: itemBody, line: lineNo });
          }
        } else if (currentSection === 'environment') {
          const unq = unquoteYaml(itemBody);
          const eqIdx = unq.indexOf('=');
          if (eqIdx !== -1) {
            const envKey = unq.slice(0, eqIdx).trim();
            const envVal = unq.slice(eqIdx + 1).trim();
            if (SECRET_KEY_RE.test(envKey) && !isInterpolatedOrEmpty(envVal)) {
              currentService.envSecrets.push({ key: envKey, line: lineNo });
            }
          }
        }
      }
    }

    if (services.size === 0) {
      findings.push({
        line: 1,
        service: 'global',
        code: 'NO_SERVICES_FOUND',
        severity: 'error',
        message: 'No services block or service definitions found in Compose file.'
      });
    }

    for (const svc of services.values()) {
      // 1. Check image tag (:latest or unpinned tag)
      if (svc.image) {
        const img = svc.image;
        const hasDigest = img.includes('@sha256:');
        const lastSlash = img.lastIndexOf('/');
        const lastColon = img.lastIndexOf(':');
        const tag = lastColon > lastSlash ? img.slice(lastColon + 1) : '';
        if (!hasDigest && (tag === 'latest' || tag === '')) {
          findings.push({
            line: svc.imageLine,
            service: svc.name,
            code: 'UNPINNED_IMAGE_TAG',
            severity: 'warning',
            message: `Line ${svc.imageLine} (${svc.name}): image "${img}" uses ${tag === 'latest' ? 'mutable :latest tag' : 'implicit :latest (no version tag)'}. Pin an explicit version tag or digest.`
          });
        }
      } else if (!svc.hasBuild) {
        findings.push({
          line: svc.line,
          service: svc.name,
          code: 'MISSING_IMAGE_OR_BUILD',
          severity: 'error',
          message: `Line ${svc.line} (${svc.name}): service defines neither "image:" nor "build:".`
        });
      }

      // 2. Check exposed DB ports
      for (const p of svc.ports) {
        const portIssue = inspectPortBinding(p.raw, svc.name, svc.image, p.line);
        if (portIssue) findings.push(portIssue);
      }

      // 3. Check restart policy
      if (!svc.hasRestartPolicy) {
        findings.push({
          line: svc.line,
          service: svc.name,
          code: 'MISSING_RESTART_POLICY',
          severity: 'warning',
          message: `Line ${svc.line} (${svc.name}): missing "restart:" policy (for example "restart: unless-stopped" or deploy.restart_policy).`
        });
      }

      // 4. Check memory limits
      if (!svc.hasMemLimit) {
        findings.push({
          line: svc.line,
          service: svc.name,
          code: 'MISSING_MEMORY_LIMIT',
          severity: 'warning',
          message: `Line ${svc.line} (${svc.name}): missing memory limit ("mem_limit:" or "deploy.resources.limits.memory").`
        });
      }

      // 5. Check hardcoded secrets
      for (const sec of svc.envSecrets) {
        findings.push({
          line: sec.line,
          service: svc.name,
          code: 'HARDCODED_SECRET',
          severity: 'error',
          message: `Line ${sec.line} (${svc.name}): hardcoded credential in "${sec.key}". Inject via \${${sec.key}}, env_file, or Docker secrets.`
        });
      }
    }

    const hasError = findings.some((f) => f.severity === 'error');
    const hasWarn = findings.some((f) => f.severity === 'warning');

    return {
      services: Array.from(services.values()).map((s) => ({
        name: s.name,
        line: s.line,
        image: s.image,
        restart: s.restart || (s.hasRestartPolicy ? 'deploy.restart_policy' : 'none'),
        hasMemLimit: s.hasMemLimit,
        portsCount: s.ports.length,
        hardcodedSecretsCount: s.envSecrets.length
      })),
      findings,
      status: hasError ? 'error' : hasWarn ? 'warning' : 'ok'
    };
  }

  // --- 3. Cron Expression Parser & Next-5-Runs Debugger ---

  const MONTH_NAMES = Object.freeze({
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
  });

  const DOW_NAMES = Object.freeze({
    sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6
  });

  const MONTH_LABELS = Object.freeze([
    '', 'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ]);

  const DOW_LABELS = Object.freeze([
    'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
  ]);

  const CRON_PRESETS = Object.freeze({
    '@yearly': '0 0 1 1 *',
    '@annually': '0 0 1 1 *',
    '@monthly': '0 0 1 * *',
    '@weekly': '0 0 * * 0',
    '@daily': '0 0 * * *',
    '@midnight': '0 0 * * *',
    '@hourly': '0 * * * *'
  });

  function parseCronAtom(token, min, max, names, isDow) {
    const clean = token.trim().toLowerCase();
    if (!clean) return null;
    if (names && Object.prototype.hasOwnProperty.call(names, clean)) {
      return names[clean];
    }
    if (!/^\d+$/.test(clean)) return null;
    const n = Number(clean);
    if (!Number.isInteger(n)) return null;
    if (isDow && n === 7) return 0;
    if (n < min || n > max) return null;
    return n;
  }

  function parseCronField(rawField, min, max, label, names, isDow) {
    const str = String(rawField || '').trim();
    if (!str) {
      return { ok: false, error: `${label} field is empty.` };
    }

    const isWildcard = str === '*';
    const values = new Set();
    const parts = str.split(',');

    for (const part of parts) {
      if (!part) {
        return { ok: false, error: `Invalid empty list element in ${label} field "${rawField}".` };
      }

      const slashParts = part.split('/');
      if (slashParts.length > 2) {
        return { ok: false, error: `Invalid step syntax "${part}" in ${label} field.` };
      }

      const rangePart = slashParts[0];
      let step = 1;
      if (slashParts.length === 2) {
        if (!/^\d+$/.test(slashParts[1])) {
          return { ok: false, error: `Step value "${slashParts[1]}" in ${label} field must be a positive integer.` };
        }
        step = Number(slashParts[1]);
        if (step <= 0 || step > (max - min + 1)) {
          return { ok: false, error: `Step value "${slashParts[1]}" in ${label} field must be between 1 and ${max - min + 1}.` };
        }
      }

      let start = min;
      let end = max;

      if (rangePart === '*') {
        start = min;
        end = max;
      } else if (rangePart.includes('-')) {
        const dashParts = rangePart.split('-');
        if (dashParts.length !== 2) {
          return { ok: false, error: `Invalid range "${rangePart}" in ${label} field.` };
        }
        const a = parseCronAtom(dashParts[0], min, isDow ? 7 : max, names, false);
        const b = parseCronAtom(dashParts[1], min, isDow ? 7 : max, names, false);
        if (a === null || b === null) {
          return { ok: false, error: `Out-of-range value in "${rangePart}" for ${label} (${min} to ${max}).` };
        }
        if (a > b) {
          return { ok: false, error: `Range start ${a} exceeds end ${b} in ${label} field "${rangePart}".` };
        }
        start = a;
        end = b;
      } else {
        const single = parseCronAtom(rangePart, min, isDow ? 7 : max, names, isDow);
        if (single === null) {
          return { ok: false, error: `Invalid value "${rangePart}" in ${label} field (allowed ${min} to ${max}).` };
        }
        if (slashParts.length === 2) {
          start = single;
          end = max;
        } else {
          start = single;
          end = single;
        }
      }

      for (let v = start; v <= end; v += step) {
        values.add(isDow && v === 7 ? 0 : v);
      }
    }

    const sorted = Array.from(values).sort((a, b) => a - b);
    return {
      ok: true,
      raw: str,
      isWildcard,
      set: new Set(sorted),
      list: sorted
    };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function describeCron(fields) {
    const [minF, hourF, domF, monF, dowF] = fields;
    const pieces = [];

    if (minF.raw === '*' && hourF.raw === '*') {
      pieces.push('Every minute');
    } else if (minF.raw.startsWith('*/') && hourF.raw === '*') {
      pieces.push(`Every ${minF.raw.slice(2)} minutes`);
    } else if (minF.list.length === 1 && hourF.raw === '*') {
      pieces.push(`At minute ${minF.list[0]} past every hour`);
    } else if (minF.list.length === 1 && hourF.raw.startsWith('*/')) {
      pieces.push(`At minute ${pad2(minF.list[0])} past every ${hourF.raw.slice(2)} hours`);
    } else if (minF.list.length === 1 && hourF.list.length === 1) {
      pieces.push(`At ${pad2(hourF.list[0])}:${pad2(minF.list[0])} UTC`);
    } else {
      const mins = minF.raw === '*' ? 'every minute' : `minute(s) ${minF.list.join(', ')}`;
      const hrs = hourF.raw === '*' ? 'every hour' : `hour(s) ${hourF.list.map(pad2).join(', ')} UTC`;
      pieces.push(`At ${mins} of ${hrs}`);
    }

    if (!domF.isWildcard && !dowF.isWildcard) {
      const domDesc = `day-of-month ${domF.list.join(', ')}`;
      const dowDesc = dowF.list.map((d) => DOW_LABELS[d]).join(', ');
      pieces.push(`on ${domDesc} OR on ${dowDesc} (standard cron OR rule when both DOM and DOW are restricted)`);
    } else if (!domF.isWildcard) {
      pieces.push(`on day ${domF.list.join(', ')} of the month`);
    } else if (!dowF.isWildcard) {
      pieces.push(`on ${dowF.list.map((d) => DOW_LABELS[d]).join(', ')}`);
    } else {
      pieces.push('every day');
    }

    if (!monF.isWildcard) {
      pieces.push(`in ${monF.list.map((m) => MONTH_LABELS[m]).join(', ')}`);
    }

    return pieces.join(' ') + '.';
  }

  const MAX_DAYS_PER_MONTH = Object.freeze([0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);

  function hasValidCalendarDay(domSet, monSet) {
    for (const m of monSet) {
      const maxD = MAX_DAYS_PER_MONTH[m];
      for (const d of domSet) {
        if (d <= maxD) return true;
      }
    }
    return false;
  }

  function computeNextCronRuns(fields, fromDate, count) {
    const [minF, hourF, domF, monF, dowF] = fields;
    const base = fromDate instanceof Date ? new Date(fromDate.getTime()) : new Date(fromDate || Date.now());
    if (Number.isNaN(base.getTime())) return [];

    // If DOM is restricted and DOW is wildcard, check if any month in monF can ever contain any day in domF
    if (!domF.isWildcard && dowF.isWildcard && !hasValidCalendarDay(domF.set, monF.set)) {
      return [];
    }

    // Advance to the next whole minute in UTC
    const cursor = new Date(Date.UTC(
      base.getUTCFullYear(),
      base.getUTCMonth(),
      base.getUTCDate(),
      base.getUTCHours(),
      base.getUTCMinutes() + 1,
      0,
      0
    ));

    const runs = [];
    const maxYear = cursor.getUTCFullYear() + 8;

    while (runs.length < count && cursor.getUTCFullYear() <= maxYear) {
      const month = cursor.getUTCMonth() + 1;
      if (!monF.set.has(month)) {
        cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
        cursor.setUTCHours(0, 0, 0, 0);
        continue;
      }

      const dom = cursor.getUTCDate();
      const dow = cursor.getUTCDay();
      let dayMatch = false;
      if (domF.isWildcard && dowF.isWildcard) {
        dayMatch = true;
      } else if (!domF.isWildcard && !dowF.isWildcard) {
        dayMatch = domF.set.has(dom) || dowF.set.has(dow);
      } else if (!domF.isWildcard) {
        dayMatch = domF.set.has(dom);
      } else {
        dayMatch = dowF.set.has(dow);
      }

      if (!dayMatch) {
        cursor.setUTCDate(cursor.getUTCDate() + 1);
        cursor.setUTCHours(0, 0, 0, 0);
        continue;
      }

      const hour = cursor.getUTCHours();
      if (!hourF.set.has(hour)) {
        cursor.setUTCHours(hour + 1, 0, 0, 0);
        continue;
      }

      const minute = cursor.getUTCMinutes();
      if (!minF.set.has(minute)) {
        cursor.setUTCMinutes(minute + 1, 0, 0);
        continue;
      }

      runs.push(cursor.toISOString().replace('.000Z', 'Z'));
      cursor.setUTCMinutes(minute + 1, 0, 0);
    }

    return runs;
  }

  function parseCron(rawExpr, options) {
    const opts = options || {};
    const count = Number.isInteger(opts.count) && opts.count > 0 ? Math.min(opts.count, 50) : 5;
    const trimmed = String(rawExpr || '').trim();

    if (!trimmed) {
      return {
        valid: false,
        expression: '',
        error: 'Enter a 5-field cron expression (minute hour day-of-month month day-of-week).',
        warnings: [],
        explanation: '',
        nextRuns: [],
        status: 'error'
      };
    }

    const normalized = CRON_PRESETS[trimmed.toLowerCase()] || trimmed;
    const tokens = normalized.split(/\s+/);

    if (tokens.length !== 5) {
      return {
        valid: false,
        expression: trimmed,
        error: `Expected 5 cron fields (minute hour day-of-month month day-of-week), found ${tokens.length}.`,
        warnings: [],
        explanation: '',
        nextRuns: [],
        status: 'error'
      };
    }

    const specs = [
      { raw: tokens[0], min: 0, max: 59, label: 'Minute', names: null, isDow: false },
      { raw: tokens[1], min: 0, max: 23, label: 'Hour', names: null, isDow: false },
      { raw: tokens[2], min: 1, max: 31, label: 'Day of month', names: null, isDow: false },
      { raw: tokens[3], min: 1, max: 12, label: 'Month', names: MONTH_NAMES, isDow: false },
      { raw: tokens[4], min: 0, max: 6, label: 'Day of week', names: DOW_NAMES, isDow: true }
    ];

    const parsedFields = [];
    for (const s of specs) {
      const res = parseCronField(s.raw, s.min, s.max, s.label, s.names, s.isDow);
      if (!res.ok) {
        return {
          valid: false,
          expression: trimmed,
          error: res.error,
          warnings: [],
          explanation: '',
          nextRuns: [],
          status: 'error'
        };
      }
      parsedFields.push(res);
    }

    const [minF, hourF, domF, monF, dowF] = parsedFields;
    const warnings = [];

    if (minF.set.size === 60 && hourF.set.size === 24 && domF.set.size === 31 && monF.set.size === 12 && dowF.set.size === 7) {
      warnings.push({
        code: 'EVERY_MINUTE_RUN',
        severity: 'warning',
        message: 'Schedule "* * * * *" triggers every single minute (1,440 times per day). Verify locking and job duration to avoid overlapping runs.'
      });
    } else if (minF.set.size >= 12 && hourF.set.size === 24) {
      warnings.push({
        code: 'HIGH_FREQUENCY_CRON',
        severity: 'warning',
        message: `High-frequency schedule (${minF.set.size * 24} runs per day). Ensure the worker finishes before the next tick.`
      });
    }

    if (!domF.isWildcard && !dowF.isWildcard) {
      warnings.push({
        code: 'DOM_AND_DOW_OR_LOGIC',
        severity: 'warning',
        message: 'Both Day-of-Month and Day-of-Week are specified. Vixie cron runs when EITHER field matches (logical OR).'
      });
    }

    if (!domF.isWildcard && domF.list.some((d) => d === 31)) {
      warnings.push({
        code: 'DAY_31_SKIPPED_MONTHS',
        severity: 'info',
        message: 'Day 31 only runs in months with 31 days (Jan, Mar, May, Jul, Aug, Oct, Dec).'
      });
    }

    const nextRuns = computeNextCronRuns(parsedFields, opts.fromDate, count);
    if (nextRuns.length === 0) {
      return {
        valid: false,
        expression: trimmed,
        error: 'Expression matches no calendar dates in the next 8 years (for example February 30).',
        warnings,
        explanation: '',
        nextRuns: [],
        status: 'error'
      };
    }

    const explanation = describeCron(parsedFields);
    const hasWarn = warnings.some((w) => w.severity === 'warning');

    return {
      valid: true,
      expression: trimmed,
      normalizedExpression: normalized,
      fields: {
        minute: minF.raw,
        hour: hourF.raw,
        dayOfMonth: domF.raw,
        month: monF.raw,
        dayOfWeek: dowF.raw
      },
      explanation,
      warnings,
      nextRuns,
      status: hasWarn ? 'warning' : 'ok'
    };
  }

  // --- 4. Markdown & JSON Report Formatter for Pro Offline Kit ---

  function buildAuditReport(state) {
    const s = state || {};
    const timestamp = s.timestamp || new Date().toISOString();
    const csvRes = validateCsv(s.csvText || '', { mode: s.csvMode || 'shopify' });
    const dockerRes = lintDockerCompose(s.dockerText || '');
    const cronRes = parseCron(s.cronExpr || '0 3 * * *', { fromDate: s.fromDate });

    const jsonReport = {
      tool: 'Preflight Fixer Pro',
      generatedAt: timestamp,
      summary: {
        csvStatus: csvRes.status,
        csvIssuesCount: csvRes.issues.length,
        dockerStatus: dockerRes.status,
        dockerFindingsCount: dockerRes.findings.length,
        cronStatus: cronRes.status,
        cronValid: cronRes.valid
      },
      csv: {
        mode: csvRes.mode,
        hasBom: csvRes.hasBom,
        totalRows: csvRes.totalRows,
        expectedColumns: csvRes.expectedColumns,
        mismatchedRows: csvRes.mismatchedRows,
        formulaCells: csvRes.formulaCells,
        duplicates: csvRes.duplicates,
        issues: csvRes.issues
      },
      dockerCompose: dockerRes,
      cron: cronRes
    };

    const mdLines = [
      '# Preflight Fixer Audit Report',
      '',
      `Generated at: ${timestamp}`,
      '',
      '## 1. CSV Import Cleaner and Validator',
      '',
      `- Preset mode: ${csvRes.modeName || csvRes.mode}`,
      `- Status: ${csvRes.status.toUpperCase()}`,
      `- UTF-8 BOM present on input: ${csvRes.hasBom ? 'Yes' : 'No (added in clean export)'}`,
      `- Total rows: ${csvRes.totalRows} (${csvRes.dataRows} data rows, ${csvRes.expectedColumns} header columns)`,
      `- Column count mismatches: ${csvRes.mismatchedRows.length}`,
      `- Formula trigger cells neutralized: ${csvRes.formulaCells.length}`,
      `- Duplicate Handle or SKU rows: ${csvRes.duplicates.length}`,
      ''
    ];

    if (csvRes.issues.length) {
      mdLines.push('### CSV Findings', '');
      for (const iss of csvRes.issues) {
        mdLines.push(`- [${iss.severity.toUpperCase()}] ${iss.message}`);
      }
      mdLines.push('');
    }

    mdLines.push(
      '## 2. Docker Compose Security and Reliability Linter',
      '',
      `- Status: ${dockerRes.status.toUpperCase()}`,
      `- Services inspected: ${dockerRes.services.length}`,
      `- Findings count: ${dockerRes.findings.length}`,
      ''
    );

    if (dockerRes.findings.length) {
      mdLines.push('### Docker Compose Findings', '');
      for (const f of dockerRes.findings) {
        mdLines.push(`- [${f.severity.toUpperCase()}] ${f.message}`);
      }
      mdLines.push('');
    }

    mdLines.push(
      '## 3. Cron Expression Parser and Next-5-Runs Debugger',
      '',
      `- Expression: \`${cronRes.expression}\``,
      `- Valid: ${cronRes.valid ? 'Yes' : 'No'}`,
      `- Schedule summary: ${cronRes.valid ? cronRes.explanation : cronRes.error}`,
      ''
    );

    if (cronRes.warnings.length) {
      mdLines.push('### Cron Warnings', '');
      for (const w of cronRes.warnings) {
        mdLines.push(`- [${w.severity.toUpperCase()}] ${w.message}`);
      }
      mdLines.push('');
    }

    if (cronRes.nextRuns.length) {
      mdLines.push('### Next 5 Scheduled Runs (UTC)', '');
      cronRes.nextRuns.forEach((run, i) => {
        mdLines.push(`${i + 1}. \`${run}\``);
      });
      mdLines.push('');
    }

    return {
      json: jsonReport,
      markdown: mdLines.join('\n')
    };
  }

  return {
    CSV_MODES,
    DB_PORTS,
    CRON_PRESETS,
    parseCsvRaw,
    sanitizeCsvCell,
    encodeRfc4180Cell,
    formatRfc4180Csv,
    validateCsv,
    lintDockerCompose,
    parseCron,
    buildAuditReport
  };
});
