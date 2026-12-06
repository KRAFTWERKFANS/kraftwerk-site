/**
 * Deterministic editorial domain SVG art generator for alternating Bento cards.
 * Produces warm-toned archival illustrations matched to each of the 8 knowledge domains
 * plus personal writing essays, zero external requests, light/dark adaptive via CSS variables.
 */

function seedHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface DomainPalette {
  bgLight: string;
  accent: string;
  soft: string;
}

const DOMAIN_PALETTES: Record<string, DomainPalette> = {
  'art-music': { bgLight: '#F7ECE6', accent: '#A85D44', soft: '#E8CFC2' },
  film: { bgLight: '#F4EAE8', accent: '#8E4348', soft: '#E3C8C5' },
  finance: { bgLight: '#EAF1EC', accent: '#3F6A4A', soft: '#C8DEC9' },
  emerging: { bgLight: '#EBF0F6', accent: '#3F6085', soft: '#C7D6E8' },
  psychology: { bgLight: '#F3ECF6', accent: '#6F5284', soft: '#DACBE3' },
  consciousness: { bgLight: '#EBF3F2', accent: '#3B6F6C', soft: '#C2DCD9' },
  politics: { bgLight: '#F5EFE5', accent: '#8B683B', soft: '#E0D1B8' },
  history: { bgLight: '#F4ECE2', accent: '#7D5A3C', soft: '#DFCEBC' },
  writing: { bgLight: '#EEF3EC', accent: '#426C46', soft: '#CEDFCC' },
};

export function getDomainPalette(domain: string): DomainPalette {
  return DOMAIN_PALETTES[domain] || DOMAIN_PALETTES.writing;
}

export function renderBentoArtSvg(domain: string, label: string, seed: string): string {
  const h = seedHash(`${domain}:${seed}`);
  const shift = (h % 14) - 7;
  const pal = getDomainPalette(domain);
  let shapes = '';

  if (domain === 'art-music') {
    const wave1: string[] = [];
    const wave2: string[] = [];
    for (let x = 16; x <= 224; x += 8) {
      const env = Math.sin(((x - 16) / 208) * Math.PI);
      const y1 = 76 + Math.sin((x + shift * 2) * 0.065) * 28 * env;
      const y2 = 76 + Math.cos((x - shift * 2) * 0.095) * 16 * env;
      wave1.push(`${x},${y1.toFixed(1)}`);
      wave2.push(`${x},${y2.toFixed(1)}`);
    }
    shapes = `
      <g stroke="currentColor" stroke-opacity="0.16" stroke-width="1">
        <line x1="16" y1="48" x2="224" y2="48"/><line x1="16" y1="62" x2="224" y2="62"/>
        <line x1="16" y1="76" x2="224" y2="76"/><line x1="16" y1="90" x2="224" y2="90"/>
        <line x1="16" y1="104" x2="224" y2="104"/>
      </g>
      <circle cx="${120 + shift * 2}" cy="76" r="34" fill="${pal.accent}" fill-opacity="0.1"/>
      <polyline fill="none" stroke="${pal.accent}" stroke-opacity="0.45" stroke-width="1.5" points="${wave2.join(' ')}"/>
      <polyline fill="none" stroke="${pal.accent}" stroke-width="2.1" points="${wave1.join(' ')}"/>
      <circle cx="${86 + shift}" cy="62" r="4.2" fill="${pal.accent}"/>
      <circle cx="${154 - shift}" cy="90" r="4.2" fill="${pal.accent}"/>
    `;
  } else if (domain === 'film') {
    let perfs = '';
    for (let x = 22; x <= 206; x += 22) {
      perfs += `<rect x="${x}" y="22" width="11" height="8" rx="1.5"/>`;
      perfs += `<rect x="${x}" y="122" width="11" height="8" rx="1.5"/>`;
    }
    shapes = `
      <g fill="currentColor" fill-opacity="0.14">${perfs}</g>
      <rect x="26" y="40" width="188" height="72" rx="4" fill="${pal.accent}" fill-opacity="0.09" stroke="${pal.accent}" stroke-width="1.8"/>
      <line x1="88" y1="40" x2="88" y2="112" stroke="${pal.accent}" stroke-opacity="0.35" stroke-width="1"/>
      <line x1="152" y1="40" x2="152" y2="112" stroke="${pal.accent}" stroke-opacity="0.35" stroke-width="1"/>
      <circle cx="${120 + shift}" cy="76" r="20" fill="none" stroke="${pal.accent}" stroke-width="1.8"/>
      <circle cx="${120 + shift}" cy="76" r="4.5" fill="${pal.accent}"/>
    `;
  } else if (domain === 'finance') {
    const baseHeights = [22, 34, 28, 46, 38, 56, 48, 66];
    let bars = '';
    for (let i = 0; i < baseHeights.length; i += 1) {
      const bh = Math.max(16, baseHeights[i] + ((h >> i) % 11) - 5);
      const bx = 28 + i * 24;
      bars += `<rect x="${bx}" y="${120 - bh}" width="12" height="${bh}" rx="2" fill="${pal.accent}" fill-opacity="0.22" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="0.9"/>`;
    }
    shapes = `
      <g stroke="currentColor" stroke-opacity="0.14" stroke-width="1">
        <line x1="22" y1="42" x2="218" y2="42"/><line x1="22" y1="68" x2="218" y2="68"/>
        <line x1="22" y1="94" x2="218" y2="94"/><line x1="22" y1="120" x2="218" y2="120"/>
      </g>
      ${bars}
      <path fill="none" stroke="${pal.accent}" stroke-width="2.1" d="M28,108 C68,98 92,70 128,74 C162,78 184,52 212,38"/>
      <circle cx="212" cy="38" r="4.2" fill="${pal.accent}"/>
    `;
  } else if (domain === 'emerging') {
    shapes = `
      <g stroke="currentColor" stroke-opacity="0.18" stroke-width="1" fill="none">
        <polygon points="120,24 186,56 186,102 120,130 54,102 54,56"/>
        <line x1="120" y1="24" x2="120" y2="130"/>
        <line x1="54" y1="56" x2="186" y2="102"/>
        <line x1="186" y1="56" x2="54" y2="102"/>
      </g>
      <polygon points="120,42 ${166 + shift},66 154,110 86,108 ${76 - shift},64" fill="${pal.accent}" fill-opacity="0.16" stroke="${pal.accent}" stroke-width="1.9"/>
      <circle cx="120" cy="42" r="3.8" fill="${pal.accent}"/>
      <circle cx="${166 + shift}" cy="66" r="3.8" fill="${pal.accent}"/>
      <circle cx="${76 - shift}" cy="64" r="3.8" fill="${pal.accent}"/>
      <circle cx="120" cy="78" r="4.6" fill="${pal.accent}"/>
    `;
  } else if (domain === 'psychology') {
    shapes = `
      <g stroke="currentColor" stroke-opacity="0.14" stroke-width="1">
        <line x1="120" y1="20" x2="120" y2="132"/>
        <line x1="30" y1="76" x2="210" y2="76"/>
      </g>
      <circle cx="${96 + shift}" cy="76" r="38" fill="${pal.accent}" fill-opacity="0.1" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="1.5"/>
      <circle cx="${144 - shift}" cy="76" r="38" fill="${pal.accent}" fill-opacity="0.1" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="1.5"/>
      <circle cx="${96 + shift}" cy="76" r="20" fill="none" stroke="${pal.accent}" stroke-width="1.8"/>
      <circle cx="${144 - shift}" cy="76" r="20" fill="none" stroke="${pal.accent}" stroke-width="1.8"/>
      <circle cx="120" cy="76" r="4.5" fill="${pal.accent}"/>
    `;
  } else if (domain === 'consciousness') {
    shapes = `
      <ellipse cx="120" cy="76" rx="82" ry="32" fill="none" stroke="currentColor" stroke-opacity="0.18" stroke-width="1.1"/>
      <ellipse cx="120" cy="76" rx="64" ry="26" transform="rotate(-18 120 76)" fill="${pal.accent}" fill-opacity="0.08" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="1.5"/>
      <ellipse cx="120" cy="76" rx="64" ry="26" transform="rotate(18 120 76)" fill="${pal.accent}" fill-opacity="0.08" stroke="${pal.accent}" stroke-width="1.9"/>
      <circle cx="120" cy="76" r="16" fill="${pal.accent}" fill-opacity="0.22"/>
      <circle cx="120" cy="76" r="4.5" fill="${pal.accent}"/>
    `;
  } else if (domain === 'politics') {
    shapes = `
      <g stroke="currentColor" stroke-opacity="0.18" stroke-width="1.2">
        <line x1="34" y1="46" x2="206" y2="46"/>
        <line x1="28" y1="114" x2="212" y2="114"/>
        <line x1="38" y1="106" x2="202" y2="106"/>
      </g>
      <polygon points="38,46 120,24 202,46" fill="${pal.accent}" fill-opacity="0.12" stroke="${pal.accent}" stroke-width="1.8"/>
      <g stroke="${pal.accent}" stroke-opacity="0.65" stroke-width="2.2">
        <line x1="58" y1="50" x2="58" y2="106"/><line x1="89" y1="50" x2="89" y2="106"/>
        <line x1="120" y1="50" x2="120" y2="106"/><line x1="151" y1="50" x2="151" y2="106"/>
        <line x1="182" y1="50" x2="182" y2="106"/>
      </g>
      <circle cx="120" cy="36" r="3.6" fill="${pal.accent}"/>
    `;
  } else if (domain === 'history') {
    shapes = `
      <g stroke="currentColor" stroke-opacity="0.16" stroke-width="1">
        <line x1="24" y1="50" x2="216" y2="50"/><line x1="24" y1="74" x2="216" y2="74"/>
        <line x1="24" y1="98" x2="216" y2="98"/><line x1="24" y1="120" x2="216" y2="120"/>
      </g>
      <path fill="none" stroke="${pal.accent}" stroke-opacity="0.5" stroke-width="1.6" d="M24,88 Q74,66 120,82 T216,70"/>
      <path fill="none" stroke="${pal.accent}" stroke-width="2" d="M24,108 Q82,90 128,102 T216,92"/>
      <circle cx="${164 + shift}" cy="48" r="18" fill="${pal.accent}" fill-opacity="0.12" stroke="${pal.accent}" stroke-width="1.7"/>
      <line x1="${164 + shift}" y1="26" x2="${164 + shift}" y2="70" stroke="${pal.accent}" stroke-width="1.3"/>
      <line x1="${142 + shift}" y1="48" x2="${186 + shift}" y2="48" stroke="${pal.accent}" stroke-width="1.3"/>
      <circle cx="${164 + shift}" cy="48" r="3.4" fill="${pal.accent}"/>
    `;
  } else {
    // Personal writing editorial manuscript grid
    shapes = `
      <rect x="34" y="24" width="172" height="104" rx="8" fill="${pal.accent}" fill-opacity="0.08" stroke="${pal.accent}" stroke-opacity="0.4" stroke-width="1.4"/>
      <line x1="80" y1="24" x2="80" y2="128" stroke="currentColor" stroke-opacity="0.15" stroke-width="1"/>
      <line x1="164" y1="24" x2="164" y2="128" stroke="currentColor" stroke-opacity="0.15" stroke-width="1"/>
      <line x1="92" y1="46" x2="152" y2="46" stroke="${pal.accent}" stroke-width="2.4" stroke-linecap="round"/>
      <line x1="92" y1="62" x2="154" y2="62" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="92" y1="76" x2="146" y2="76" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="92" y1="90" x2="152" y2="90" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="92" y1="104" x2="136" y2="104" stroke="${pal.accent}" stroke-opacity="0.55" stroke-width="1.6" stroke-linecap="round"/>
      <rect x="172" y="54" width="24" height="30" rx="4" fill="${pal.accent}" fill-opacity="0.2"/>
      <circle cx="57" cy="46" r="4.2" fill="${pal.accent}"/>
    `;
  }

  return `<svg class="kw-bento-art-svg" viewBox="0 0 240 152" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg">${shapes}</svg>`;
}
