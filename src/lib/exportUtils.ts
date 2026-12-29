import type { DataRecord, FieldDefinition } from '../types';
import { computeSummary, extractMetricValues, maskFieldValue } from './stats';
import { formatDateTime } from './format.ts';

function downloadTimestamped(blob: Blob, prefix: string, ext: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${prefix}_${stamp}.${ext}`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Neutralizes spreadsheet formula injection including leading whitespace,
// control characters, and full-width formula trigger characters.
const CSV_FORMULA_TRIGGER_RE = /^[\s\u0000-\u001F\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20\uFF5C|]/;

export function neutralizeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === undefined || value === null ? '' : String(value);
  const str = CSV_FORMULA_TRIGGER_RE.test(raw) || /^[\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function exportWorkspaceBackupJson(snapshot: {
  workspaceName: string;
  exportedAt: string;
  retentionPolicy: Record<string, string>;
  dashboards: unknown[];
  sources: unknown[];
  alertRules: unknown[];
  policies: unknown;
}): void {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
    type: 'application/json;charset=utf-8;',
  });
  downloadTimestamped(blob, `${snapshot.workspaceName}_配置备份`, 'json');
}

function getVisibleNumericFields(
  fields: FieldDefinition[],
  maskedFields: string[],
): FieldDefinition[] {
  return fields.filter((f) => f.isNumeric && !maskedFields.includes(f.key));
}

export function exportAsCsv(
  records: DataRecord[],
  fields: FieldDefinition[],
  maskedFields: string[],
  sourceName: string,
): void {
  const headers = ['时间标签', '区域', '类别', ...fields.map((f) => f.label), '异常标记'];
  const lines = [
    headers.map(neutralizeCsvCell).join(','),
    ...records.map((row) =>
      [
        row.label,
        row.region,
        row.category,
        ...fields.map((f) => (maskedFields.includes(f.key) ? maskFieldValue(row[f.key]) : row[f.key])),
        row.isAnomaly ? '异常' : '正常',
      ]
        .map(neutralizeCsvCell)
        .join(','),
    ),
  ];

  // UTF-8 BOM ensures Excel opens Chinese headers cleanly
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  downloadTimestamped(blob, sourceName, 'csv');
}

export function exportAsJson(
  records: DataRecord[],
  fields: FieldDefinition[],
  maskedFields: string[],
  sourceName: string,
): void {
  const sanitizedRecords = records.map((row) => {
    const copy: Record<string, unknown> = {
      id: row.id,
      timestamp: row.timestamp,
      label: row.label,
      region: row.region,
      category: row.category,
      isAnomaly: Boolean(row.isAnomaly),
    };
    fields.forEach((f) => {
      copy[f.key] = maskedFields.includes(f.key) ? maskFieldValue(row[f.key]) : row[f.key];
    });
    return copy;
  });

  const summary = Object.fromEntries(
    getVisibleNumericFields(fields, maskedFields).map((f) => [
      f.key,
      computeSummary(extractMetricValues(records, f.key)),
    ]),
  );

  const blob = new Blob(
    [
      JSON.stringify(
        {
          sourceName,
          exportedAt: new Date().toISOString(),
          recordCount: records.length,
          maskedFields,
          methodology: {
            missingValues: 'ignore_null_empty_non_finite',
            stdDevMode: 'sample (n-1, Bessel correction)',
            percentileMethod: 'R-7 linear interpolation',
            zScoreMinSamples: 5,
            zeroStdDevHandling: 'step_change_guard_no_div_zero',
          },
          summary,
          data: sanitizedRecords,
        },
        null,
        2,
      ),
    ],
    { type: 'application/json;charset=utf-8;' },
  );
  downloadTimestamped(blob, sourceName, 'json');
}

export function exportAsMarkdown(
  records: DataRecord[],
  fields: FieldDefinition[],
  maskedFields: string[],
  sourceName: string,
): void {
  const lines = [
    `# ${sourceName} — 实时统计分析报告`,
    '',
    `- 导出时间: ${formatDateTime(new Date())}`,
    `- 样本数量: ${records.length} 条`,
    `- 异常样本数: ${records.filter((r) => r.isAnomaly).length} 条`,
    `- 脱敏字段: ${maskedFields.length > 0 ? maskedFields.join('、') : '无'}`,
    '- 统计口径: 忽略空值/非有限数值 · 样本标准差 (n-1) · P95/中位数采用 R-7 线性插值 · σ=0 阶跃保护',
    '',
    '## 核心统计指标摘要',
    '',
    '| 指标 | 有效/忽略 | 均值 | 中位数 | 标准差 (n-1) | 最小值 | 最大值 | P95 (R-7) |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...getVisibleNumericFields(fields, maskedFields).map((f) => {
      const s = computeSummary(extractMetricValues(records, f.key));
      const sdLabel = s.insufficientSamples
        ? '样本不足'
        : s.zeroStdDev
          ? '0.00 (恒定)'
          : s.stdDev.toFixed(2);
      return `| ${f.label} | ${s.validCount}/${s.ignoredCount} | ${s.mean.toFixed(2)} | ${s.median.toFixed(2)} | ${sdLabel} | ${s.min.toFixed(2)} | ${s.max.toFixed(2)} | ${s.p95.toFixed(2)} |`;
    }),
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8;' });
  downloadTimestamped(blob, `${sourceName}_报告`, 'md');
}

export function exportChartAsPng(containerEl: HTMLElement | null, filename: string): boolean {
  if (!containerEl) return false;
  const svg =
    containerEl.querySelector<SVGSVGElement>('svg.recharts-surface') ||
    containerEl.querySelector<SVGSVGElement>('.recharts-wrapper svg') ||
    containerEl.querySelector<SVGSVGElement>('svg');
  if (!svg) return false;

  const cloned = svg.cloneNode(true) as SVGSVGElement;
  const rect = svg.getBoundingClientRect();
  const width = Math.max(600, Math.round(rect.width));
  const height = Math.max(320, Math.round(rect.height));
  cloned.setAttribute('width', String(width));
  cloned.setAttribute('height', String(height));
  cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

  const svgBlob = new Blob([new XMLSerializer().serializeToString(cloned)], {
    type: 'image/svg+xml;charset=utf-8',
  });
  const url = URL.createObjectURL(svgBlob);

  const img = new Image();
  img.onload = () => {
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) downloadTimestamped(pngBlob, filename, 'png');
      }, 'image/png');
    }
    URL.revokeObjectURL(url);
  };
  img.onerror = () => URL.revokeObjectURL(url);
  img.src = url;
  return true;
}
