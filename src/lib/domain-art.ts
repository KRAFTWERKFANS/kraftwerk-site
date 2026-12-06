/**
 * Editorial domain SVG motif sprite & lightweight <use> references for Bento cards.
 * Emits ONE shared <svg class="sr-only"><defs><symbol>...</symbol></defs></svg> per page
 * and lets every card reference it via <svg><use href="#motif-..." /></svg>, saving 2-4 KB per card.
 */

export interface DomainPalette {
  bgLight: string;
  accent: string;
  soft: string;
}

export const DOMAIN_PALETTES: Record<string, DomainPalette> = {
  'art-music': { bgLight: '#F7ECE6', accent: '#A85D44', soft: '#E8CFC2' },
  film: { bgLight: '#F4EAE8', accent: '#8E4348', soft: '#E3C8C5' },
  finance: { bgLight: '#EAF1EC', accent: '#3F6A4A', soft: '#C8DEC9' },
  tech: { bgLight: '#EBF0F6', accent: '#3F6085', soft: '#C7D6E8' },
  science: { bgLight: '#E8F3F5', accent: '#2D6872', soft: '#BEDFE4' },
  psychology: { bgLight: '#F3ECF6', accent: '#6F5284', soft: '#DACBE3' },
  consciousness: { bgLight: '#EBF3F2', accent: '#3B6F6C', soft: '#C2DCD9' },
  politics: { bgLight: '#F5EFE5', accent: '#8B683B', soft: '#E0D1B8' },
  history: { bgLight: '#F4ECE2', accent: '#7D5A3C', soft: '#DFCEBC' },
  writing: { bgLight: '#EEF3EC', accent: '#426C46', soft: '#CEDFCC' },
};

const VALID_MOTIFS = new Set(Object.keys(DOMAIN_PALETTES));

export function getDomainPalette(domain: string): DomainPalette {
  return DOMAIN_PALETTES[domain] || DOMAIN_PALETTES.writing;
}

export function getDomainMotifId(domain: string): string {
  return `motif-${VALID_MOTIFS.has(domain) ? domain : 'writing'}`;
}

function buildSymbolShapes(domain: string): string {
  const pal = getDomainPalette(domain);
  const gOpen = `<g style="color:var(--domain-accent,${pal.accent})">`;

  if (domain === 'art-music') {
    const w1: string[] = [];
    const w2: string[] = [];
    for (let x = 16; x <= 224; x += 16) {
      const env = Math.sin(((x - 16) / 208) * Math.PI);
      w1.push(`${x},${(76 + Math.sin(x * 0.065) * 28 * env).toFixed(1)}`);
      w2.push(`${x},${(76 + Math.cos(x * 0.095) * 16 * env).toFixed(1)}`);
    }
    return `<g stroke="currentColor" stroke-opacity=".16"><path d="M16 48H224M16 62H224M16 76H224M16 90H224M16 104H224"/></g>${gOpen}<circle cx="120" cy="76" r="34" fill="currentColor" fill-opacity=".1"/><polyline fill="none" stroke="currentColor" stroke-opacity=".45" stroke-width="1.5" points="${w2.join(' ')}"/><polyline fill="none" stroke="currentColor" stroke-width="2.1" points="${w1.join(' ')}"/><circle cx="86" cy="62" r="4.2" fill="currentColor"/><circle cx="154" cy="90" r="4.2" fill="currentColor"/></g>`;
  }
  if (domain === 'film') {
    let perfs = '';
    for (let x = 22; x <= 206; x += 26) {
      perfs += `<rect x="${x}" y="22" width="11" height="8" rx="1.5"/><rect x="${x}" y="122" width="11" height="8" rx="1.5"/>`;
    }
    return `<g fill="currentColor" fill-opacity=".14">${perfs}</g>${gOpen}<rect x="26" y="40" width="188" height="72" rx="4" fill="currentColor" fill-opacity=".09" stroke="currentColor" stroke-width="1.8"/><path stroke="currentColor" stroke-opacity=".35" d="M88 40V112M152 40V112"/><circle cx="120" cy="76" r="20" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="120" cy="76" r="4.5" fill="currentColor"/></g>`;
  }
  if (domain === 'finance') {
    const hs = [22, 34, 28, 46, 38, 56, 48, 66];
    const bars = hs.map((bh, i) => `<rect x="${28 + i * 24}" y="${120 - bh}" width="12" height="${bh}" rx="2"/>`).join('');
    return `<g stroke="currentColor" stroke-opacity=".14"><path d="M22 42H218M22 68H218M22 94H218M22 120H218"/></g>${gOpen}<g fill="currentColor" fill-opacity=".22" stroke="currentColor" stroke-opacity=".55" stroke-width=".9">${bars}</g><path fill="none" stroke="currentColor" stroke-width="2.1" d="M28 108C68 98 92 70 128 74 162 78 184 52 212 38"/><circle cx="212" cy="38" r="4.2" fill="currentColor"/></g>`;
  }
  if (domain === 'tech') {
    return `<g stroke="currentColor" stroke-opacity=".18" fill="none"><polygon points="120,24 186,56 186,102 120,130 54,102 54,56"/><path d="M120 24V130M54 56L186 102M186 56L54 102"/></g>${gOpen}<polygon points="120,42 166,66 154,110 86,108 76,64" fill="currentColor" fill-opacity=".16" stroke="currentColor" stroke-width="1.9"/><g fill="currentColor"><circle cx="120" cy="42" r="3.8"/><circle cx="166" cy="66" r="3.8"/><circle cx="76" cy="64" r="3.8"/><circle cx="120" cy="78" r="4.6"/></g></g>`;
  }
  if (domain === 'science') {
    return `<g stroke="currentColor" stroke-opacity=".16" fill="none"><circle cx="120" cy="76" r="48"/><path d="M40 76H200M120 20V132"/></g>${gOpen}<ellipse cx="120" cy="76" rx="56" ry="20" transform="rotate(-30 120 76)" fill="currentColor" fill-opacity=".08" stroke="currentColor" stroke-width="1.7"/><ellipse cx="120" cy="76" rx="56" ry="20" transform="rotate(30 120 76)" fill="currentColor" fill-opacity=".08" stroke="currentColor" stroke-width="1.7"/><circle cx="120" cy="76" r="10" fill="currentColor" fill-opacity=".22" stroke="currentColor" stroke-width="1.6"/><circle cx="120" cy="76" r="3.8" fill="currentColor"/><circle cx="168" cy="48" r="3.5" fill="currentColor"/><circle cx="72" cy="104" r="3.5" fill="currentColor"/></g>`;
  }
  if (domain === 'psychology') {
    return `<path stroke="currentColor" stroke-opacity=".14" d="M120 20V132M30 76H210"/>${gOpen}<g fill="currentColor" fill-opacity=".1" stroke="currentColor" stroke-opacity=".55" stroke-width="1.5"><circle cx="96" cy="76" r="38"/><circle cx="144" cy="76" r="38"/></g><g fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="96" cy="76" r="20"/><circle cx="144" cy="76" r="20"/></g><circle cx="120" cy="76" r="4.5" fill="currentColor"/></g>`;
  }
  if (domain === 'consciousness') {
    return `<ellipse cx="120" cy="76" rx="82" ry="32" fill="none" stroke="currentColor" stroke-opacity=".18" stroke-width="1.1"/>${gOpen}<ellipse cx="120" cy="76" rx="64" ry="26" transform="rotate(-18 120 76)" fill="currentColor" fill-opacity=".08" stroke="currentColor" stroke-opacity=".55" stroke-width="1.5"/><ellipse cx="120" cy="76" rx="64" ry="26" transform="rotate(18 120 76)" fill="currentColor" fill-opacity=".08" stroke="currentColor" stroke-width="1.9"/><circle cx="120" cy="76" r="16" fill="currentColor" fill-opacity=".22"/><circle cx="120" cy="76" r="4.5" fill="currentColor"/></g>`;
  }
  if (domain === 'politics') {
    return `<path stroke="currentColor" stroke-opacity=".18" stroke-width="1.2" d="M34 46H206M28 114H212M38 106H202"/>${gOpen}<polygon points="38,46 120,24 202,46" fill="currentColor" fill-opacity=".12" stroke="currentColor" stroke-width="1.8"/><path stroke="currentColor" stroke-opacity=".65" stroke-width="2.2" d="M58 50V106M89 50V106M120 50V106M151 50V106M182 50V106"/><circle cx="120" cy="36" r="3.6" fill="currentColor"/></g>`;
  }
  if (domain === 'history') {
    return `<path stroke="currentColor" stroke-opacity=".16" d="M24 50H216M24 74H216M24 98H216M24 120H216"/>${gOpen}<path fill="none" stroke="currentColor" stroke-opacity=".5" stroke-width="1.6" d="M24 88Q74 66 120 82T216 70"/><path fill="none" stroke="currentColor" stroke-width="2" d="M24 108Q82 90 128 102T216 92"/><circle cx="164" cy="48" r="18" fill="currentColor" fill-opacity=".12" stroke="currentColor" stroke-width="1.7"/><path stroke="currentColor" stroke-width="1.3" d="M164 26V70M142 48H186"/><circle cx="164" cy="48" r="3.4" fill="currentColor"/></g>`;
  }
  return `<path stroke="currentColor" stroke-opacity=".15" d="M80 24V128M164 24V128"/>${gOpen}<rect x="34" y="24" width="172" height="104" rx="8" fill="currentColor" fill-opacity=".08" stroke="currentColor" stroke-opacity=".4" stroke-width="1.4"/><line x1="92" y1="46" x2="152" y2="46" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path stroke="currentColor" stroke-opacity=".55" stroke-width="1.6" stroke-linecap="round" d="M92 62H154M92 76H146M92 90H152M92 104H136"/><rect x="172" y="54" width="24" height="30" rx="4" fill="currentColor" fill-opacity=".2"/><circle cx="57" cy="46" r="4.2" fill="currentColor"/></g>`;
}

export function renderDomainMotifSprite(): string {
  const symbols = Object.keys(DOMAIN_PALETTES)
    .map((d) => `<symbol id="motif-${d}" viewBox="0 0 240 152">${buildSymbolShapes(d)}</symbol>`)
    .join('');
  return `<svg class="sr-only" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg"><defs>${symbols}</defs></svg>`;
}

export function renderBentoArtUseSvg(domain: string, label: string): string {
  return `<svg class="kw-bento-art-svg" viewBox="0 0 240 152" role="img" aria-label="${label}"><use href="#${getDomainMotifId(domain)}"/></svg>`;
}

export function renderBentoArtSvg(domain: string, label: string, _seed = ''): string {
  return renderBentoArtUseSvg(domain, label);
}
