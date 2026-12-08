/**
 * Continuous-Horizon Franco-Belgian Ligne Claire Moebius Historical Mural Panels (12/12)
 *
 * Strictly aligned with the AI-generated Panel 1 & Panel 12 NOW PNGs (`1200×896`):
 * - Exact aspect ratio `viewBox="0 0 300 224"` (1200 / 4 × 896 / 4)
 * - Straight flat horizon locked at `y = 117.6` (52.5% = 470 / 896)
 * - Pale dusty turquoise sky (#9DCAD8) with shared diagonal parallel ink hatching (#mb-mural-sky-hatch)
 * - Layered terracotta rust-red flat-topped mesas (#C45334) & warm ochre desert plain (#EFE3C8 / #D8AD73)
 * - Crisp 1.0–1.15px black ink lines (#1F1B17)
 *
 * Used seamlessly for Panels 2–11 (and as fallback for Panels 1 & 12 on older editions)
 * until the daily Cloudflare Worker rotates AI PNGs into each panel slot.
 */

const INK = '#1F1B17';
const SKY = '#9DCAD8';
const SAND = '#EFE3C8';
const OCHRE = '#D8AD73';
const RUST = '#C45334';
const RUST_DARK = '#A94328';
const STONE = '#8D867B';
const SLATE = '#5B7D8C';
const IVORY = '#FBF7EE';

const H = '117.6'; // Exact 52.5% horizon matching Panel 1 & Panel 12 NOW (y=470/896)

export function renderMoebiusMuralDefs(): string {
  return `<svg class="kw-mural-defs" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden"><defs><pattern id="mb-mural-sky-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)"><line x1="0" y1="0" x2="0" y2="7" stroke="${INK}" stroke-width="0.45" stroke-opacity="0.16"/></pattern><linearGradient id="mb-mural-sand" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#E7D3AA"/><stop offset="55%" stop-color="${SAND}"/><stop offset="100%" stop-color="#E5CE9F"/></linearGradient></defs></svg>`;
}

interface PanelBackdrop {
  mesaPath: string;
  mesaShadow: string;
  ridgePath: string;
  foreground: string;
}

const PANELS: Record<number, PanelBackdrop> = {
  // Panel 1 fallback (for historical editions without AI PNG)
  1: {
    mesaPath: `M0 ${H} L18 96 H64 L82 ${H} M218 ${H} L234 94 H284 L300 ${H}`,
    mesaShadow: `M52 96 H64 L82 ${H} H64 Z M268 94 H284 L300 ${H} H278 Z`,
    ridgePath: `M82 ${H} L112 107 H156 L176 ${H}`,
    foreground: `
      <polygon points="146,120 122,184 170,184" fill="${SKY}" fill-opacity="0.52" stroke="${INK}" stroke-width="1.15"/>
      <path d="M22 108 L138 150 M156 146 L210 140 L256 44" stroke="${SLATE}" stroke-width="2" fill="none"/>
      <path d="M74 198 L82 152 H102 L108 198 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="92" cy="142" r="8" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <ellipse cx="212" cy="176" rx="18" ry="11" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M216 168 V138" stroke="${INK}" stroke-width="4.2" stroke-linecap="round"/>
      <path d="M216 168 V138" stroke="${IVORY}" stroke-width="2.4" stroke-linecap="round"/>
      <rect x="210" y="122" width="12" height="14" fill="${INK}"/>
      <path d="M206 136 H226" stroke="${INK}" stroke-width="1.3"/>
    `,
  },

  // Panel 2: 500 BC · 节制、愚行与公共城邦
  2: {
    mesaPath: `M0 ${H} L24 98 H74 L94 ${H} M204 ${H} L226 92 H276 L300 ${H}`,
    mesaShadow: `M60 98 H74 L94 ${H} H74 Z M260 92 H276 L300 ${H} H276 Z`,
    ridgePath: `M108 ${H} L134 108 H186 L204 ${H}`,
    foreground: `
      <!-- Inverted Doric column -->
      <rect x="74" y="182" width="46" height="12" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M84 182 L88 128 H106 L110 182 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M92 128 V182 M98 128 V182 M103 128 V182" stroke="${INK}" stroke-width="0.65" opacity="0.55"/>
      <rect x="78" y="120" width="38" height="8" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <!-- Philosopher peering into own hat with telescope -->
      <path d="M86 120 L92 84 H104 L108 120 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="98" cy="76" r="7.5" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M104 78 L124 88 L121 93 L102 82 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M122 86 Q132 76 142 88 H120 Z" fill="${INK}"/>
      <!-- Classical stone fountain & mortarboard owl folding paper planes -->
      <ellipse cx="206" cy="186" rx="34" ry="8" fill="${SKY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M196 184 V156 H216 V184" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M190 156 Q206 148 222 156 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <ellipse cx="206" cy="142" rx="10" ry="12" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M194 128 L206 123 L218 128 L206 133 Z" fill="${INK}"/>
      <path d="M160 112 L182 104 L170 120 Z M136 144 L156 138 L146 152 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },

  // Panel 3: 1850 · 飞剪船与风帆极速
  3: {
    mesaPath: `M0 ${H} L14 102 H52 L68 ${H} M232 ${H} L248 94 H292 L300 ${H}`,
    mesaShadow: `M42 102 H52 L68 ${H} H54 Z M278 94 H292 L300 ${H} H286 Z`,
    ridgePath: `M72 ${H} L104 109 H160 L184 ${H}`,
    foreground: `
      <!-- Turquoise desert mirage lagoon -->
      <path d="M24 182 Q96 170 168 178 Q228 184 278 176 Q256 196 164 196 Q74 196 24 182 Z" fill="${SKY}" fill-opacity="0.72" stroke="${INK}" stroke-width="1"/>
      <!-- Sleek three-masted California clipper ship -->
      <path d="M74 176 L92 186 H198 L224 168 L206 174 H92 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M116 174 V86 M148 174 V76 M178 174 V92" stroke="${INK}" stroke-width="1.15"/>
      <path d="M98 158 Q114 134 116 102 L134 114 Q128 140 132 158 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M132 158 Q146 126 148 90 L168 106 Q162 136 166 158 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M166 158 Q178 134 178 106 L196 118 Q190 140 194 158 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M196 126 L230 164 L196 158 Z" fill="${OCHRE}" fill-opacity="0.75" stroke="${INK}" stroke-width="0.95"/>
      <!-- Pocket-watch hare at bowsprit -->
      <circle cx="222" cy="158" r="5" fill="${IVORY}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M220 153 L218 144 M224 153 L226 144" stroke="${INK}" stroke-width="0.95"/>
      <!-- Tiny trailing wooden tea tub -->
      <path d="M40 182 H64 L60 190 H44 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <circle cx="52" cy="176" r="4.5" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },

  // Panel 4: 1916 · 自助货架与匿名秩序
  4: {
    mesaPath: `M0 ${H} L28 96 H82 L98 ${H} M214 ${H} L232 98 H282 L300 ${H}`,
    mesaShadow: `M68 96 H82 L98 ${H} H80 Z M268 98 H282 L300 ${H} H282 Z`,
    ridgePath: `M108 ${H} L130 108 H196 L214 ${H}`,
    foreground: `
      <!-- Orderly desert supermarket shelves archway -->
      <rect x="34" y="128" width="66" height="62" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M34 146 H100 M34 164 H100 M56 128 V190 M78 128 V190" stroke="${INK}" stroke-width="0.9"/>
      <rect x="40" y="135" width="10" height="11" fill="${RUST}" stroke="${INK}" stroke-width="0.75"/>
      <rect x="62" y="136" width="10" height="10" fill="${SKY}" stroke="${INK}" stroke-width="0.75"/>
      <rect x="84" y="152" width="10" height="12" fill="${OCHRE}" stroke="${INK}" stroke-width="0.75"/>
      <rect x="40" y="154" width="10" height="10" fill="${SKY}" stroke="${INK}" stroke-width="0.75"/>
      <!-- Top-hatted banker pushing brass-gear trolley -->
      <path d="M126 192 L130 144 H146 L150 192 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="138" cy="134" r="7.5" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <rect x="132" y="114" width="12" height="14" fill="${INK}"/>
      <path d="M126 128 H150" stroke="${INK}" stroke-width="1.3"/>
      <path d="M152 150 H164 L170 180 H214 L220 156 H166" fill="none" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="174" cy="190" r="6" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <circle cx="208" cy="190" r="6" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <circle cx="188" cy="166" r="11" fill="${OCHRE}" stroke="${INK}" stroke-width="1.05"/>
      <circle cx="206" cy="172" r="5.5" fill="${RUST}" stroke="${INK}" stroke-width="0.95"/>
      <!-- Turnstile & pigeon with abacus -->
      <rect x="242" y="156" width="16" height="36" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <path d="M228 168 H272" stroke="${INK}" stroke-width="1.2"/>
      <ellipse cx="250" cy="148" rx="10" ry="7" fill="${SKY}" stroke="${INK}" stroke-width="1"/>
    `,
  },

  // Panel 5: 1926 · 审美自治与伦理天平
  5: {
    mesaPath: `M0 ${H} L22 94 H68 L88 ${H} M212 ${H} L232 95 H280 L300 ${H}`,
    mesaShadow: `M54 94 H68 L88 ${H} H70 Z M264 95 H280 L300 ${H} H280 Z`,
    ridgePath: `M96 ${H} L126 106 H184 L208 ${H}`,
    foreground: `
      <!-- Grand brass balance scale on plinth -->
      <rect x="128" y="176" width="44" height="18" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M150 96 V176 M94 114 L206 104" stroke="${INK}" stroke-width="1.25"/>
      <path d="M94 114 L82 152 H106 Z M206 104 L194 142 H218 Z" fill="none" stroke="${INK}" stroke-width="0.9"/>
      <path d="M80 152 Q94 160 108 152 Z M192 142 Q206 150 220 142 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <!-- Bust on left pan, law folio on right pan -->
      <path d="M86 152 L90 132 Q94 126 98 132 L102 152 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <rect x="196" y="128" width="20" height="14" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <!-- Presiding barrister fox/cat in white wig -->
      <path d="M134 176 L140 138 H160 L166 176 Z" fill="${INK}" stroke="${INK}" stroke-width="1"/>
      <circle cx="150" cy="128" r="8.5" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <path d="M140 126 Q140 116 150 116 Q160 116 160 126 Q162 134 156 136 H144 Q138 134 140 126 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.95"/>
      <!-- Palette behind curtain edge -->
      <path d="M242 126 H274 V192 H242 Z" fill="${RUST}" fill-opacity="0.75" stroke="${INK}" stroke-width="1.05"/>
      <ellipse cx="234" cy="154" rx="11" ry="7" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
    `,
  },

  // Panel 6: 1932 · 现象学与生活世界
  6: {
    mesaPath: `M0 ${H} L26 96 H72 L92 ${H} M218 ${H} L236 92 H286 L300 ${H}`,
    mesaShadow: `M58 96 H72 L92 ${H} H74 Z M270 92 H286 L300 ${H} H282 Z`,
    ridgePath: `M104 ${H} L134 109 H190 L214 ${H}`,
    foreground: `
      <!-- Upright desert mirror showing floating Escher cafe & miniature house -->
      <rect x="122" y="76" width="56" height="114" rx="28" fill="${SKY}" fill-opacity="0.58" stroke="${INK}" stroke-width="1.25"/>
      <rect x="127" y="81" width="46" height="104" rx="23" fill="none" stroke="${INK}" stroke-width="0.85"/>
      <path d="M138 124 L150 112 L162 124 V134 H138 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M136 154 H146 V148 H154 V142 H164 V154 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M114 190 H186" stroke="${INK}" stroke-width="1.2"/>
      <!-- Left Viennese scholar in trench coat -->
      <path d="M62 192 L68 134 H88 L94 192 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="78" cy="124" r="8" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M68 120 H88 L84 113 H72 Z" fill="${INK}"/>
      <!-- Right mirror scholar -->
      <path d="M206 192 L212 134 H232 L238 192 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="222" cy="124" r="8" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M212 120 H232 L228 113 H216 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.95"/>
    `,
  },

  // Panel 7: 1954 · 微缩模型与特摄工艺
  7: {
    mesaPath: `M0 ${H} L20 98 H66 L84 ${H} M210 ${H} L230 93 H282 L300 ${H}`,
    mesaShadow: `M54 98 H66 L84 ${H} H66 Z M266 93 H282 L300 ${H} H280 Z`,
    ridgePath: `M94 ${H} L124 107 H182 L206 ${H}`,
    foreground: `
      <!-- Miniature wooden tokusatsu stage with steel tower -->
      <rect x="64" y="176" width="172" height="16" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M136 176 L148 106 L160 176 M140 154 H156 M143 136 H153" fill="none" stroke="${RUST}" stroke-width="1.4"/>
      <rect x="106" y="152" width="18" height="24" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <rect x="172" y="158" width="16" height="18" fill="${SKY}" stroke="${INK}" stroke-width="1"/>
      <!-- Director in beret holding tweezers -->
      <path d="M56 176 L62 128 H82 L88 176 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="72" cy="118" r="8" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M62 114 Q72 105 84 114 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M84 140 L108 134" stroke="${INK}" stroke-width="1.1"/>
      <!-- Polite suited kaiju stepping over cables with teacup -->
      <path d="M196 176 L202 124 Q212 114 222 124 L228 176 Z" fill="${SLATE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M226 138 L234 134 L228 128 M228 152 L236 148 L230 142" fill="${OCHRE}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M188 144 H198 L196 151 H190 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },

  // Panel 8: 1977 · 非语言声景与机器共情
  8: {
    mesaPath: `M0 ${H} L24 96 H70 L88 ${H} M218 ${H} L236 94 H284 L300 ${H}`,
    mesaShadow: `M56 96 H70 L88 ${H} H70 Z M268 94 H284 L300 ${H} H282 Z`,
    ridgePath: `M98 ${H} L130 107 H186 L210 ${H}`,
    foreground: `
      <!-- Round brass clockwork robot -->
      <circle cx="88" cy="160" r="20" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <rect x="76" y="122" width="24" height="18" rx="4" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="84" cy="131" r="2.2" fill="${SKY}" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="94" cy="131" r="2.2" fill="${SKY}" stroke="${INK}" stroke-width="0.8"/>
      <path d="M82 180 V194 M94 180 V194" stroke="${INK}" stroke-width="1.2"/>
      <!-- Giant antique gramophone horn -->
      <rect x="132" y="170" width="38" height="22" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M150 170 V148 L124 128 Q138 112 154 122 L152 148" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <!-- Translucent turquoise sound bubbles -->
      <circle cx="174" cy="112" r="11" fill="${SKY}" fill-opacity="0.55" stroke="${INK}" stroke-width="0.95"/>
      <circle cx="196" cy="96" r="9" fill="${SKY}" fill-opacity="0.55" stroke="${INK}" stroke-width="0.95"/>
      <path d="M172 115 V107 L178 105 V113" stroke="${INK}" stroke-width="0.95" fill="none"/>
      <!-- Listening cat with vintage round headphones -->
      <path d="M214 192 L220 144 H240 L246 192 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="230" cy="134" r="10.5" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M218 134 Q218 116 230 116 Q242 116 242 134" fill="none" stroke="${INK}" stroke-width="1.4"/>
      <circle cx="218" cy="134" r="4" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
      <circle cx="242" cy="134" r="4" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },

  // Panel 9: 2006 · 火星沟壑与行星水史
  9: {
    mesaPath: `M0 ${H} L18 92 H76 L96 ${H} M196 ${H} L218 90 H278 L300 ${H}`,
    mesaShadow: `M60 92 H76 L96 ${H} H78 Z M260 90 H278 L300 ${H} H278 Z`,
    ridgePath: `M104 ${H} L134 106 H180 L196 ${H}`,
    foreground: `
      <!-- Terracotta crater gully & turquoise water ribbon -->
      <path d="M180 132 L262 140 L276 192 H166 Z" fill="${RUST}" fill-opacity="0.72" stroke="${INK}" stroke-width="1.1"/>
      <path d="M220 136 Q204 156 206 174 Q206 188 184 194 Q206 200 226 190 Q232 174 226 154 Z" fill="${SKY}" stroke="${INK}" stroke-width="1"/>
      <!-- Single pocket umbrella cloud -->
      <path d="M194 74 Q204 60 218 64 Q230 58 238 70 Q242 80 228 82 H200 Q188 82 194 74 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M204 94 Q216 82 228 94 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.95"/>
      <!-- Six-wheeled vintage rover with magnifying glass -->
      <rect x="64" y="156" width="66" height="22" rx="3" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="76" cy="186" r="7.5" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="97" cy="186" r="7.5" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="118" cy="186" r="7.5" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M130 162 L156 154" stroke="${INK}" stroke-width="1.2"/>
      <circle cx="164" cy="151" r="9" fill="${SKY}" fill-opacity="0.5" stroke="${INK}" stroke-width="1.15"/>
      <!-- Tiny teacup by puddle -->
      <path d="M174 184 H186 L184 191 H176 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },

  // Panel 10: 2018 · 逃逸环路与应激记忆
  10: {
    mesaPath: `M0 ${H} L26 96 H72 L90 ${H} M214 ${H} L232 95 H280 L300 ${H}`,
    mesaShadow: `M58 96 H72 L90 ${H} H72 Z M264 95 H280 L300 ${H} H280 Z`,
    ridgePath: `M102 ${H} L134 108 H186 L210 ${H}`,
    foreground: `
      <!-- Open pocket-watch sand labyrinth -->
      <ellipse cx="160" cy="176" rx="58" ry="18" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <ellipse cx="160" cy="176" rx="44" ry="13" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <ellipse cx="160" cy="176" rx="28" ry="8" fill="none" stroke="${INK}" stroke-width="0.95" stroke-dasharray="14 5"/>
      <path d="M104 166 Q116 126 160 124 Q198 124 214 156" fill="none" stroke="${OCHRE}" stroke-width="2.4"/>
      <path d="M104 166 Q116 126 160 124 Q198 124 214 156" fill="none" stroke="${INK}" stroke-width="1"/>
      <!-- Watchful lab-coat detective hound -->
      <path d="M56 192 L62 136 H82 L88 192 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="72" cy="126" r="8" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <path d="M84 146 L104 142" stroke="${INK}" stroke-width="1.1"/>
      <!-- Helmeted mouse & brass alarm bell -->
      <circle cx="232" cy="172" r="10" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M222 172 H242 M232 162 V154" stroke="${RUST}" stroke-width="1.2"/>
      <ellipse cx="204" cy="174" rx="10" ry="7" fill="${STONE}" stroke="${INK}" stroke-width="1"/>
      <path d="M196 168 Q204 158 212 168 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.95"/>
    `,
  },

  // Panel 11: 2026 · 超轻暗物质与超低轨推进
  11: {
    mesaPath: `M0 ${H} L22 95 H74 L92 ${H} M212 ${H} L232 92 H284 L300 ${H}`,
    mesaShadow: `M60 95 H74 L92 ${H} H74 Z M268 92 H284 L300 ${H} H282 Z`,
    ridgePath: `M104 ${H} L136 108 H190 L210 ${H}`,
    foreground: `
      <!-- Low-flying copper VLEO satellite with butterfly net in hatched sky -->
      <rect x="122" y="54" width="34" height="20" rx="3" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <rect x="84" y="59" width="34" height="10" fill="${IVORY}" stroke="${INK}" stroke-width="0.95"/>
      <rect x="160" y="59" width="34" height="10" fill="${IVORY}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M132 68 Q139 64 146 68" stroke="${INK}" stroke-width="1.3" fill="none"/>
      <path d="M156 70 L186 84" stroke="${INK}" stroke-width="1.1"/>
      <ellipse cx="196" cy="88" rx="11" ry="14" transform="rotate(-24 196 88)" fill="${SKY}" fill-opacity="0.45" stroke="${INK}" stroke-width="1"/>
      <!-- Tabletop atomic clock & dark-matter wave strings on desert -->
      <rect x="86" y="160" width="128" height="10" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M98 170 V194 M202 170 V194" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="122" cy="146" r="12" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="122" cy="146" r="8" fill="${IVORY}" stroke="${INK}" stroke-width="0.85"/>
      <path d="M122 146 V140 M122 146 L127 148" stroke="${INK}" stroke-width="0.95"/>
      <!-- Wave ripples & owl physicist -->
      <path d="M144 148 Q156 132 168 148 Q180 164 192 148" fill="none" stroke="${RUST}" stroke-width="1.25"/>
      <path d="M144 148 Q156 164 168 148 Q180 132 192 148" fill="none" stroke="${SLATE}" stroke-width="1.1" stroke-dasharray="3 2"/>
      <path d="M222 194 L228 144 H246 L252 194 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="237" cy="134" r="9" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
    `,
  },

  // Panel 12 fallback (for historical editions without AI PNG)
  12: {
    mesaPath: `M0 ${H} L20 94 H68 L88 ${H} M216 ${H} L236 96 H286 L300 ${H}`,
    mesaShadow: `M54 94 H68 L88 ${H} H70 Z M270 96 H286 L300 ${H} H282 Z`,
    ridgePath: `M98 ${H} L132 108 H194 L214 ${H}`,
    foreground: `
      <!-- Sunlit archway of stacked books -->
      <path d="M88 192 V114 Q88 86 136 86 Q184 86 184 114 V192 H166 V118 Q166 102 136 102 Q106 102 106 118 V192 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M88 134 H106 M88 152 H106 M88 170 H106 M166 134 H184 M166 152 H184 M166 170 H184" stroke="${INK}" stroke-width="0.9"/>
      <!-- Quiet reader inside arch -->
      <path d="M122 192 L126 150 H146 L150 192 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="136" cy="140" r="7.5" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M126 158 H146" stroke="${IVORY}" stroke-width="3"/>
      <!-- Glowing turquoise cloud above -->
      <path d="M122 120 Q128 112 138 114 Q146 110 150 118 Q152 124 142 125 H124 Z" fill="${SKY}" stroke="${INK}" stroke-width="0.85"/>
      <!-- Brass clockwork parrot with megaphone outside -->
      <ellipse cx="222" cy="170" rx="11" ry="16" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M232 158 L252 148 V168 L232 162 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
    `,
  },
};

export function renderMoebiusMuralPanelSvg(
  panelNumber: number,
  alt: string
): string {
  const safePanel = Math.max(1, Math.min(12, Math.floor(panelNumber)));
  const p = PANELS[safePanel] || PANELS[2];
  const safeAlt = (alt || `墨比斯历史长卷第 ${safePanel} 格`)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const body = `
    <rect x="0" y="0" width="300" height="${H}" fill="${SKY}"/>
    <rect x="0" y="0" width="300" height="${H}" fill="url(#mb-mural-sky-hatch)"/>
    <path d="M24 34 Q48 24 72 34 M192 28 Q224 18 258 28" stroke="${IVORY}" stroke-width="1.1" fill="none" opacity="0.72"/>
    <path d="${p.ridgePath}" fill="${OCHRE}" stroke="${INK}" stroke-width="0.9"/>
    <path d="${p.mesaPath}" fill="${RUST}" stroke="${INK}" stroke-width="1.05"/>
    <path d="${p.mesaShadow}" fill="${RUST_DARK}" opacity="0.55"/>
    <rect x="0" y="${H}" width="300" height="106.4" fill="url(#mb-mural-sand)"/>
    <line x1="0" y1="${H}" x2="300" y2="${H}" stroke="${INK}" stroke-width="1.1"/>
    <path d="M14 144 Q86 138 148 144 M186 154 Q238 148 288 154 M28 206 Q150 200 272 206" stroke="${INK}" stroke-width="0.65" fill="none" opacity="0.38"/>
    ${p.foreground}
  `
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s*\n\s*/g, '')
    .replace(/>\s+</g, '><')
    .trim();

  return `<svg class="kw-edifice-svg is-moebius" viewBox="0 0 300 224" width="1200" height="896" role="img" aria-label="${safeAlt}" data-moebius-mural-panel="${safePanel}">${body}</svg>`;
}

export function renderStandaloneMoebiusMuralSvg(panelNumber: number): string {
  const safePanel = Math.max(1, Math.min(12, Math.floor(panelNumber)));
  const p = PANELS[safePanel] || PANELS[2];
  const defs = `<defs><pattern id="mb-mural-sky-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)"><line x1="0" y1="0" x2="0" y2="7" stroke="${INK}" stroke-width="0.45" stroke-opacity="0.16"/></pattern><linearGradient id="mb-mural-sand" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#E7D3AA"/><stop offset="55%" stop-color="${SAND}"/><stop offset="100%" stop-color="#E5CE9F"/></linearGradient></defs>`;
  const body = `
    <rect x="0" y="0" width="300" height="${H}" fill="${SKY}"/>
    <rect x="0" y="0" width="300" height="${H}" fill="url(#mb-mural-sky-hatch)"/>
    <path d="M24 34 Q48 24 72 34 M192 28 Q224 18 258 28" stroke="${IVORY}" stroke-width="1.1" fill="none" opacity="0.72"/>
    <path d="${p.ridgePath}" fill="${OCHRE}" stroke="${INK}" stroke-width="0.9"/>
    <path d="${p.mesaPath}" fill="${RUST}" stroke="${INK}" stroke-width="1.05"/>
    <path d="${p.mesaShadow}" fill="${RUST_DARK}" opacity="0.55"/>
    <rect x="0" y="${H}" width="300" height="106.4" fill="url(#mb-mural-sand)"/>
    <line x1="0" y1="${H}" x2="300" y2="${H}" stroke="${INK}" stroke-width="1.1"/>
    <path d="M14 144 Q86 138 148 144 M186 154 Q238 148 288 154 M28 206 Q150 200 272 206" stroke="${INK}" stroke-width="0.65" fill="none" opacity="0.38"/>
    ${p.foreground}
  `
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s*\n\s*/g, '')
    .replace(/>\s+</g, '><')
    .trim();

  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="1200" height="896" viewBox="0 0 300 224">${defs}${body}</svg>`;
}
