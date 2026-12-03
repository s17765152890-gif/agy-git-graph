import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const FONT_SETTINGS = join(
  homedir(),
  '.gemini',
  'antigravity',
  'sidecar_data',
  'agy-powertools',
  'inspector',
  'settings.json',
);

export function powertoolsFontCss() {
  try {
    const settings = JSON.parse(readFileSync(FONT_SETTINGS, 'utf8'));
    const font = typeof settings.fontFamily === 'string' ? settings.fontFamily.replace(/["\\]/g, '').trim() : '';
    const weight = Number(settings.fontWeight);
    const rules = [];
    if (font && font.length <= 128 && !/[;{}<>\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(font)) {
      rules.push('--ui-font: "' + font + '", var(--ui-font-default);');
    }
    if (Number.isInteger(weight) && weight >= 1 && weight <= 1000) {
      rules.push('--ui-font-weight: ' + weight + ';');
    }
    return rules.length ? ':root { ' + rules.join(' ') + ' }' : '';
  } catch {
    return '';
  }
}

export function renderIndexHtml({ mcpBridgeScript = '' } = {}) {
  let html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
    .replace('/*__POWERTOOLS_FONT_CSS__*/', () => powertoolsFontCss());
  if (mcpBridgeScript) {
    const safeScript = mcpBridgeScript.replace(/<\/script/gi, '<\\/script');
    html = html.replace('<!--__MCP_APP_BRIDGE__-->', () => `<script>\n${safeScript}\n</script>`);
  }
  return html;
}
