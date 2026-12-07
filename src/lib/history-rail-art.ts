/**
 * History Rail Pen-and-Watercolor Absurdist Illustration Engine (V11)
 *
 * Generates crisp 4:3 (800x600 / viewBox="0 0 400 300") standalone SVG files on pure
 * #FFFFFF paper ground so CSS `mix-blend-mode: multiply` (light) and
 * `mix-blend-mode: screen; filter: invert(1) hue-rotate(180deg)` (dark) fuse every
 * illustration seamlessly into the page paper with ZERO frames, borders, or HTML bloat.
 *
 * Aesthetic: Monty Python dry surrealism × vintage Victorian dip-pen engraving × soft watercolor wash.
 * Zero <text> elements inside illustrations.
 */

export const HISTORY_RAIL_ACTORS = [
  'alchemist',
  'philosopher',
  'captain',
  'banker',
  'judge-cat',
  'scholar',
  'director',
  'robot',
  'rover',
  'detective',
  'physicist',
  'reader',
  'goose',
  'musician',
  'bureaucrat',
  'historian',
] as const;

export const HISTORY_RAIL_PROPS = [
  'prism',
  'pedestal',
  'clipper',
  'trolley',
  'scales',
  'mirror',
  'miniature',
  'gramophone',
  'teapot',
  'labyrinth',
  'satellite',
  'arch-library',
  'hourglass',
  'telescope',
  'typewriter',
  'globe',
] as const;

export const HISTORY_RAIL_TWISTS = [
  'clouds',
  'orbit',
  'curtain',
  'rain-umbrella',
  'stars',
  'paper-planes',
  'bubbles',
  'floating-hand',
  'stairs',
  'clockwork',
  'spotlight',
  'birds',
] as const;

export type HistoryRailActor = (typeof HISTORY_RAIL_ACTORS)[number];
export type HistoryRailProp = (typeof HISTORY_RAIL_PROPS)[number];
export type HistoryRailTwist = (typeof HISTORY_RAIL_TWISTS)[number];

const ACTOR_SET = new Set<string>(HISTORY_RAIL_ACTORS);
const PROP_SET = new Set<string>(HISTORY_RAIL_PROPS);
const TWIST_SET = new Set<string>(HISTORY_RAIL_TWISTS);

function fnvHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const SVG_STYLES =
  '.k{fill:none;stroke:#1E1D1A;stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round}' +
  '.t{fill:none;stroke:#1E1D1A;stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round}' +
  '.h{fill:none;stroke:#1E1D1A;stroke-opacity:.34;stroke-width:.95;stroke-linecap:round}' +
  '.d{fill:none;stroke:#1E1D1A;stroke-opacity:.42;stroke-width:1.25;stroke-dasharray:4 4;stroke-linecap:round}' +
  '.f{fill:#1E1D1A;stroke:none}' +
  '.p{fill:#FFFFFF;stroke:#1E1D1A;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
  '.sg{fill:#5F9B65;fill-opacity:.24;stroke:none}' +
  '.sgs{fill:#5F9B65;fill-opacity:.48;stroke:#1E1D1A;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}' +
  '.oc{fill:#C87D4B;fill-opacity:.26;stroke:none}' +
  '.ocs{fill:#C87D4B;fill-opacity:.52;stroke:#1E1D1A;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}' +
  '.bl{fill:#4C7294;fill-opacity:.24;stroke:none}' +
  '.bls{fill:#4C7294;fill-opacity:.46;stroke:#1E1D1A;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}' +
  '.sp{fill:#9E7B56;fill-opacity:.2;stroke:none}';

/**
 * 12 Hand-Crafted Bespoke Absurdist Pen-and-Watercolor Scenes for NO. 003 · 2026-12-07
 * ViewBox: 0 0 400 300 (4:3, exported at width="800" height="600")
 */
export const BESPOKE_HISTORY_SCENES: Record<string, string> = {
  // 01: 3000 BC 青金石与光学之蓝 — Alchemist with giant prism shooting beam at top-hatted blue goose rejecting blue light back to sky
  'bespoke:no003-01':
    '<g filter="url(#wb)">' +
    '<ellipse class="bl" cx="272" cy="148" rx="92" ry="74"/>' +
    '<ellipse class="oc" cx="106" cy="176" rx="68" ry="52"/>' +
    '<ellipse class="sg" cx="204" cy="218" rx="110" ry="30"/>' +
    '</g>' +
    '<path class="h" d="M36 244Q200 236 366 244M52 252Q200 247 344 252"/>' +
    // Light rays entering & refracting + goose bouncing blue ray back up
    '<path class="d" d="M26 78L162 146M208 156L262 170M294 146L364 52"/>' +
    '<polygon class="bl" points="206,144 282,158 278,186 202,162"/>' +
    '<polygon class="oc" points="208,136 268,128 270,144 206,148"/>' +
    // Alchemist on left with monocle & pointed coat holding prism tripod
    '<g class="p">' +
    '<circle cx="88" cy="116" r="15"/>' +
    '<path d="M68 134L88 130L108 134L118 228H58Z"/>' +
    '<polygon points="154,180 184,114 214,180"/>' +
    '</g>' +
    '<path class="ocs" d="M72 103Q88 74 106 103Z"/>' +
    '<circle class="t" cx="95" cy="115" r="5"/><path class="t" d="M100 115L106 126"/>' +
    '<path class="k" d="M106 146L158 150M72 152L58 178M184 180V242M164 242L184 212L204 242M76 228V242M98 228V242"/>' +
    '<path class="h" d="M68 150H108M66 164H110M64 178H112M174 146L194 176"/>' +
    // Pile of lapis lazuli mineral chunks
    '<g class="bls">' +
    '<polygon points="222,240 236,220 256,226 250,242"/>' +
    '<polygon points="248,242 264,218 286,228 278,242"/>' +
    '<polygon points="326,242 340,224 358,232 352,242"/>' +
    '</g>' +
    // Deadpan top-hatted blue goose bouncing rays with wooden paddle/stamp
    '<g class="bls">' +
    '<path d="M262 206C262 180 288 170 314 176C334 182 344 202 332 216C316 230 268 226 262 206Z"/>' +
    '<path d="M276 186C268 156 270 124 286 114C296 108 308 116 304 128C298 140 292 152 294 182Z"/>' +
    '</g>' +
    '<path class="ocs" d="M272 122L252 126L273 132Z"/>' +
    '<g class="f"><rect x="278" y="88" width="24" height="24" rx="2"/><rect x="272" y="110" width="36" height="4"/><circle cx="284" cy="122" r="2.2"/></g>' +
    '<rect class="sgs" x="278" y="104" width="24" height="5"/>' +
    // Goose wing holding bounce paddle
    '<path class="k" d="M286 226L280 242M306 226L312 242M272 184L244 156"/>' +
    '<ellipse class="p" cx="238" cy="148" rx="14" ry="20" transform="rotate(-24 238 148)"/>' +
    '<path class="t" d="M234 138L244 156M228 148L248 148M354 50L366 44L362 58M340 72L346 66"/>',

  // 02: 500 BC 节制、愚行与公共城邦 — Philosopher on inverted marble pedestal peering inside his own hat while scholarly owl folds scrolls into paper planes
  'bespoke:no003-02':
    '<g filter="url(#wb)">' +
    '<ellipse class="sg" cx="152" cy="148" rx="84" ry="70"/>' +
    '<ellipse class="oc" cx="292" cy="158" rx="74" ry="58"/>' +
    '<ellipse class="sp" cx="204" cy="236" rx="136" ry="22"/>' +
    '</g>' +
    '<path class="h" d="M32 248Q200 240 368 248"/>' +
    // Inverted classical column pedestal
    '<g class="p">' +
    '<polygon points="94,180 186,180 168,242 112,242"/>' +
    '<rect x="86" y="168" width="108" height="14" rx="2"/>' +
    '<rect x="102" y="238" width="76" height="10" rx="2"/>' +
    '</g>' +
    '<path class="h" d="M122 182V238M140 182V238M158 182V238"/>' +
    // Toga philosopher bent over peering through brass spyglass straight into his own giant hat
    '<g class="p">' +
    '<path d="M112 168L118 112L152 108L160 168Z"/>' +
    '<circle cx="136" cy="90" r="14"/>' +
    '<path d="M188 94C188 70 228 70 228 94V122H188Z"/>' +
    '</g>' +
    '<path class="sgs" d="M116 122L154 134L150 166H114Z"/>' +
    '<polygon class="ocs" points="146,92 188,104 186,114 144,100"/>' +
    '<path class="k" d="M178 122H238M150 116L186 116M126 102Q136 114 146 102"/>' +
    '<circle class="f" cx="141" cy="88" r="2"/>' +
    // Fountain basin & mortarboard owl folding logic scrolls into paper planes
    '<g class="p">' +
    '<path d="M266 210H354L344 244H276Z"/>' +
    '<ellipse cx="310" cy="210" rx="44" ry="9"/>' +
    '<ellipse cx="298" cy="146" rx="24" ry="30"/>' +
    '</g>' +
    '<g class="bls"><ellipse cx="310" cy="210" rx="34" ry="5"/></g>' +
    '<g class="f"><polygon points="274,116 298,104 322,116 298,126"/><circle cx="290" cy="138" r="3"/><circle cx="306" cy="138" r="3"/></g>' +
    '<g class="t"><circle cx="290" cy="138" r="6.5"/><circle cx="306" cy="138" r="6.5"/><path d="M318 116V132"/></g>' +
    '<polygon class="ocs" points="295,144 301,144 298,151"/>' +
    '<path class="k" d="M286 174L282 192M308 174L312 192M276 150L254 162"/>' +
    // Flying paper airplanes made of logic scrolls
    '<g class="p">' +
    '<polygon points="242,62 280,50 256,74"/>' +
    '<polygon points="318,76 360,68 332,92"/>' +
    '<polygon points="244,158 274,166 254,176"/>' +
    '</g>' +
    '<path class="d" d="M224 78Q246 66 266 56M284 96Q312 88 338 78M268 174Q286 188 304 206"/>',

  // 03: 1850 飞剪船与风帆极速 — Razor-thin California clipper with stopwatch rabbit figurehead towing Victorian gentleman drinking tea in a tub
  'bespoke:no003-03':
    '<g filter="url(#wb)">' +
    '<ellipse class="bl" cx="200" cy="216" rx="164" ry="44"/>' +
    '<ellipse class="oc" cx="144" cy="110" rx="88" ry="64"/>' +
    '<ellipse class="sg" cx="286" cy="126" rx="68" ry="52"/>' +
    '</g>' +
    // Swelling ocean waves
    '<path class="k" d="M24 226Q58 212 92 226T160 226T228 226T296 226T374 224"/>' +
    '<path class="t" d="M38 242Q76 232 114 242T190 242T266 242T358 240"/>' +
    // Razor-sharp elongated clipper hull
    '<path class="p" d="M52 204L110 192H238L216 222H82Z"/>' +
    '<path class="ocs" d="M74 202H228L222 212H80Z"/>' +
    // Towering clipper masts & billowing sails
    '<path class="k" d="M126 192V56M178 192V44M214 192V86M52 204L22 184"/>' +
    '<g class="p">' +
    '<path d="M126 68Q102 96 122 132H154Q140 98 152 68Z"/>' +
    '<path d="M178 54Q154 88 174 134H208Q192 92 206 54Z"/>' +
    '<path d="M124 140Q106 160 120 182H152Q142 160 150 140Z"/>' +
    '<path d="M176 142Q158 162 172 184H204Q194 162 202 142Z"/>' +
    '</g>' +
    '<polygon class="sgs" points="126,56 96,46 126,42"/>' +
    '<polygon class="ocs" points="178,44 148,34 178,30"/>' +
    // Stopwatch rabbit figurehead with naval bicorne hat at bow
    '<g class="p">' +
    '<ellipse cx="52" cy="176" rx="13" ry="11"/>' +
    '<path d="M46 165L40 144L52 162M56 165L60 144L62 164"/>' +
    '<circle cx="28" cy="166" r="11"/>' +
    '</g>' +
    '<path class="f" d="M36 164Q52 150 68 164Z"/>' +
    '<circle class="ocs" cx="28" cy="166" r="7.5"/>' +
    '<path class="t" d="M28 166V161M28 166L32 168M28 154V151"/>' +
    '<circle class="f" cx="46" cy="174" r="1.8"/>' +
    // Tow rope to tiny wooden tea-tub with unbothered Victorian gentleman
    '<path class="d" d="M234 206Q266 226 294 214"/>' +
    '<g class="p">' +
    '<path d="M292 208H356L348 232H300Z"/>' +
    '<circle cx="324" cy="176" r="11"/>' +
    '<path d="M312 188H336L340 208H308Z"/>' +
    '<path d="M288 188H302L300 197H290Z"/>' +
    '</g>' +
    '<g class="f"><rect x="315" y="152" width="18" height="14"/><rect x="310" y="164" width="28" height="3.5"/></g>' +
    '<path class="k" d="M312 194L298 194M336 196L354 202M352 198L364 234"/>' +
    '<path class="t" d="M294 182Q292 175 296 172M298 182Q301 176 298 172"/>',

  // 04: 1916 自助货架与匿名秩序 — Victorian iron supermarket labyrinth: banker pushing giant gear + single apple in cart while pigeon audits barcode with abacus
  'bespoke:no003-04':
    '<g filter="url(#wb)">' +
    '<ellipse class="sg" cx="196" cy="146" rx="116" ry="74"/>' +
    '<ellipse class="oc" cx="308" cy="186" rx="64" ry="52"/>' +
    '<ellipse class="sp" cx="96" cy="196" rx="62" ry="44"/>' +
    '</g>' +
    '<path class="h" d="M28 248Q200 242 372 248"/>' +
    // Neat self-service supermarket shelving arches in background
    '<g class="p">' +
    '<rect x="44" y="64" width="112" height="122" rx="4"/>' +
    '<rect x="244" y="64" width="110" height="90" rx="4"/>' +
    '</g>' +
    '<path class="k" d="M44 96H156M44 128H156M44 160H156M244 96H354M244 128H354"/>' +
    // Rows of geometric canned goods & price tags
    '<g class="sgs"><rect x="54" y="76" width="16" height="20" rx="2"/><rect x="76" y="76" width="16" height="20" rx="2"/><rect x="102" y="108" width="16" height="20" rx="2"/><rect x="258" y="76" width="18" height="20" rx="2"/></g>' +
    '<g class="ocs"><rect x="100" y="76" width="18" height="20" rx="2"/><rect x="58" y="108" width="16" height="20" rx="2"/><rect x="284" y="76" width="16" height="20" rx="2"/><rect x="310" y="108" width="18" height="20" rx="2"/></g>' +
    '<g class="bls"><rect x="126" y="76" width="18" height="20" rx="2"/><rect x="78" y="108" width="16" height="20" rx="2"/><rect x="258" y="108" width="20" height="20" rx="2"/></g>' +
    // Top-hatted banker pushing shopping trolley carrying giant brass gear + one tiny apple
    '<g class="p">' +
    '<circle cx="118" cy="146" r="12"/>' +
    '<path d="M106 159H130L134 206H102Z"/>' +
    '<polygon points="154,162 238,162 226,214 164,214"/>' +
    '<circle cx="174" cy="232" r="9"/><circle cx="218" cy="232" r="9"/>' +
    '</g>' +
    '<g class="f"><rect x="108" y="122" width="20" height="14"/><rect x="102" y="134" width="32" height="3.5"/><circle cx="122" cy="145" r="1.8"/></g>' +
    '<circle class="ocs" cx="190" cy="166" r="24"/><circle class="p" cx="190" cy="166" r="8"/>' +
    '<circle class="sgs" cx="222" cy="154" r="9"/>' +
    '<path class="k" d="M222 145Q224 139 229 140M130 168L154 162M110 206V244M126 206V244M164 214L174 223M226 214L218 223M168 186H232M186 162V214M208 162V214"/>' +
    // Turnstile & auditing pigeon with miniature abacus
    '<path class="k" d="M294 244V176M270 194H318M278 180L310 208"/>' +
    '<g class="p">' +
    '<ellipse cx="300" cy="162" rx="18" ry="12"/>' +
    '<circle cx="286" cy="148" r="9"/>' +
    '<rect x="322" y="156" width="32" height="24" rx="2"/>' +
    '</g>' +
    '<path class="ocs" d="M277 148L268 151L278 154Z"/>' +
    '<circle class="f" cx="284" cy="147" r="1.8"/>' +
    '<path class="t" d="M326 164H350M326 172H350"/><circle class="ocs" cx="332" cy="164" r="2.5"/><circle class="sgs" cx="342" cy="164" r="2.5"/><circle class="bls" cx="336" cy="172" r="2.5"/>',

  // 05: 1926 审美自治与伦理天平 — Bronze justice scales with raised-eyebrow classical bust vs law tomes, wigged cat judge & sneaky hand with palette blowing from curtain
  'bespoke:no003-05':
    '<g filter="url(#wb)">' +
    '<ellipse class="oc" cx="122" cy="164" rx="76" ry="62"/>' +
    '<ellipse class="sg" cx="278" cy="164" rx="76" ry="62"/>' +
    '<ellipse class="bl" cx="200" cy="96" rx="74" ry="44"/>' +
    '</g>' +
    '<path class="h" d="M30 250Q200 242 370 250"/>' +
    // Theatre curtains framing top edges
    '<path class="bls" d="M18 26Q64 68 38 148Q22 96 18 26Z"/>' +
    '<path class="ocs" d="M382 26Q336 68 362 148Q378 96 382 26Z"/>' +
    // Central bronze balance pillar & tilted beam
    '<path class="k" d="M200 108V244M156 244H244M170 236H230M90 124L310 144"/>' +
    '<path class="t" d="M90 124L68 188M90 124L112 188M310 144L288 204M310 144L332 204"/>' +
    '<g class="p"><path d="M56 188Q90 206 124 188Z"/><path d="M276 204Q310 222 344 204Z"/></g>' +
    // Left pan: serious classical marble bust with one skeptical raised eyebrow
    '<g class="p">' +
    '<path d="M72 188C72 172 82 168 90 168C98 168 108 172 108 188Z"/>' +
    '<ellipse cx="90" cy="148" rx="16" ry="20"/>' +
    '</g>' +
    '<path class="k" d="M80 140Q85 135 90 140M94 143H101M87 156Q90 158 94 156"/>' +
    '<g class="f"><circle cx="84" cy="146" r="1.8"/><circle cx="97" cy="147" r="1.8"/></g>' +
    // Right pan: stack of heavy ethical law tomes + quill
    '<rect class="sgs" x="284" y="186" width="52" height="16" rx="2"/>' +
    '<rect class="ocs" x="288" y="170" width="46" height="16" rx="2"/>' +
    '<rect class="p" x="292" y="156" width="40" height="14" rx="2"/>' +
    '<path class="k" d="M326 156Q336 132 346 122"/>' +
    // Wigged cat judge perched on fulcrum banging tiny gavel
    '<g class="p">' +
    '<ellipse cx="200" cy="86" rx="18" ry="15"/>' +
    '<path d="M186 76L188 60L196 70H204L212 60L214 76"/>' +
    '<path d="M180 82C174 84 174 96 182 96M220 82C226 84 226 96 218 96"/>' +
    '</g>' +
    '<g class="f"><circle cx="194" cy="85" r="2"/><circle cx="206" cy="85" r="2"/></g>' +
    '<path class="k" d="M216 92L236 82"/><rect class="ocs" x="232" y="72" width="16" height="10" rx="2" transform="rotate(28 240 77)"/>' +
    // Sneaky artist hand holding palette emerging from left curtain blowing breeze toward bust
    '<ellipse class="ocs" cx="44" cy="128" rx="16" ry="11" transform="rotate(-14 44 128)"/>' +
    '<circle class="p" cx="38" cy="128" r="3"/><circle class="sgs" cx="46" cy="124" r="2.6"/><circle class="bls" cx="52" cy="130" r="2.6"/>' +
    '<path class="d" d="M54 114Q68 110 78 118M56 122Q70 120 80 126"/>',

  // 06: 1932 现象学与生活世界 — Two identical Vienna trenchcoat scholars facing a tall translucent mirror containing a floating Escher parlor of coffee cup, stairs & streetlamp
  'bespoke:no003-06':
    '<g filter="url(#wb)">' +
    '<ellipse class="bl" cx="200" cy="148" rx="84" ry="96"/>' +
    '<ellipse class="oc" cx="84" cy="176" rx="54" ry="52"/>' +
    '<ellipse class="sg" cx="316" cy="176" rx="54" ry="52"/>' +
    '</g>' +
    '<path class="h" d="M30 252Q200 244 370 252"/>' +
    // Tall ornate Vienna mirror frame in center
    '<ellipse class="p" cx="200" cy="144" rx="64" ry="86"/>' +
    '<ellipse class="bl" cx="200" cy="144" rx="54" ry="76"/>' +
    '<path class="k" d="M200 230V250M166 250H234"/>' +
    // Inside mirror: Escher floating stairs, steaming coffee cup, miniature streetlamp
    '<path class="k" d="M164 184H180V172H196V160H212V148H228M230 112H216V122H202V132H188"/>' +
    '<path class="ocs" d="M188 94H212L208 110H192Z"/>' +
    '<path class="t" d="M212 97C218 97 218 106 210 106M196 88Q194 80 198 76M204 88Q206 80 202 76"/>' +
    '<path class="k" d="M174 152V104"/><circle class="ocs" cx="174" cy="100" r="6"/>' +
    // Left Vienna scholar in trenchcoat & fedora tipping hat
    '<g class="p">' +
    '<circle cx="88" cy="118" r="13"/>' +
    '<path d="M70 134L88 130L106 134L114 220H62Z"/>' +
    '</g>' +
    '<path class="f" d="M72 108H104C102 96 74 96 72 108Z"/>' +
    '<path class="k" d="M66 109H110M104 146L128 140M78 220V248M98 220V248M78 134L88 164L98 134"/>' +
    '<circle class="f" cx="93" cy="117" r="1.8"/>' +
    // Right mirror-twin scholar taking notes
    '<g class="p">' +
    '<circle cx="312" cy="118" r="13"/>' +
    '<path d="M294 134L312 130L330 134L338 220H286Z"/>' +
    '<rect x="268" y="140" width="18" height="22" rx="2"/>' +
    '</g>' +
    '<path class="f" d="M296 108H328C326 96 298 96 296 108Z"/>' +
    '<path class="k" d="M290 109H334M294 148L282 150M302 220V248M322 220V248M302 134L312 164L322 134"/>' +
    '<circle class="f" cx="307" cy="117" r="1.8"/>' +
    '<path class="d" d="M120 120Q160 100 200 120T280 120"/>',

  // 07: 1954 微缩模型与特摄工艺 — Beret director using tweezers on miniature Tokyo Tower & cardboard train while polite plush kaiju tiptoes with teacup
  'bespoke:no003-07':
    '<g filter="url(#wb)">' +
    '<ellipse class="oc" cx="118" cy="148" rx="76" ry="62"/>' +
    '<ellipse class="sg" cx="276" cy="142" rx="84" ry="68"/>' +
    '<ellipse class="sp" cx="200" cy="222" rx="154" ry="30"/>' +
    '</g>' +
    // Studio diorama tabletop
    '<path class="p" d="M36 204H364L376 232H24Z"/>' +
    '<path class="k" d="M52 232V256M348 232V256"/>' +
    // Miniature Tokyo Tower & tiny buildings + cardboard train
    '<polygon class="ocs" points="168,204 186,92 204,204"/>' +
    '<path class="p" d="M174 184H198M178 154H194M182 126H190"/>' +
    '<path class="k" d="M186 78V92M172 198L198 164M200 198L174 164"/>' +
    '<g class="p"><rect x="116" y="176" width="22" height="28"/><rect x="142" y="184" width="20" height="20"/><rect x="210" y="186" width="38" height="16" rx="2"/></g>' +
    '<g class="t"><circle cx="220" cy="204" r="3"/><circle cx="238" cy="204" r="3"/><rect x="216" y="190" width="8" height="6"/><rect x="228" y="190" width="8" height="6"/></g>' +
    // Beret director leaning in with giant tweezers placing a tiny streetlamp
    '<g class="p">' +
    '<circle cx="76" cy="128" r="14"/>' +
    '<path d="M54 144L76 140L96 146L100 204H52Z"/>' +
    '</g>' +
    '<path class="f" d="M58 118Q72 100 94 114Q82 124 58 118Z"/>' +
    '<path class="k" d="M92 152L134 150M134 146L156 154M134 154L156 158M156 158V178"/>' +
    '<circle class="ocs" cx="156" cy="156" r="4"/><circle class="f" cx="82" cy="127" r="1.8"/>' +
    // Polite plush kaiju tiptoeing over miniature powerline with a teacup
    '<g class="sgs">' +
    '<path d="M266 196C262 152 276 112 302 108C324 104 334 126 328 156C334 176 346 184 358 182C348 198 334 202 318 198V204H272Z"/>' +
    '<polygon points="322,118 336,112 328,128"/><polygon points="328,136 342,132 332,146"/><polygon points="332,154 346,152 334,164"/>' +
    '</g>' +
    '<circle class="p" cx="292" cy="124" r="4.5"/><circle class="f" cx="291" cy="124" r="2"/>' +
    '<path class="k" d="M276 134Q286 138 294 134M272 156L252 158"/>' +
    '<path class="p" d="M242 152H256L254 162H244Z"/><path class="t" d="M248 147Q246 141 250 138"/>' +
    '<path class="d" d="M126 78L200 44L274 78"/>',

  // 08: 1977 非语言声景与机器共情 — Retro cylindrical robot piping musical bubbles & gear-notes into giant gramophone horn while engineer listens with oversized stethoscope
  'bespoke:no003-08':
    '<g filter="url(#wb)">' +
    '<ellipse class="bl" cx="118" cy="162" rx="74" ry="64"/>' +
    '<ellipse class="oc" cx="242" cy="136" rx="78" ry="62"/>' +
    '<ellipse class="sg" cx="312" cy="196" rx="56" ry="44"/>' +
    '</g>' +
    '<path class="h" d="M26 248Q200 240 374 248"/>' +
    // Retro dome-topped cylindrical robot (R2/friendly acoustic automaton)
    '<g class="p">' +
    '<path d="M74 136C74 102 134 102 134 136Z"/>' +
    '<rect x="74" y="136" width="60" height="72" rx="6"/>' +
    '<rect x="64" y="156" width="10" height="58" rx="3"/>' +
    '<rect x="134" y="156" width="10" height="58" rx="3"/>' +
    '</g>' +
    '<rect class="bls" x="86" y="148" width="36" height="14" rx="2"/>' +
    '<circle class="ocs" cx="104" cy="120" r="8"/><circle class="f" cx="104" cy="120" r="3"/>' +
    '<path class="k" d="M104 104V90M64 214L58 242H76M144 214L150 242H132M96 208V238H112V208"/>' +
    '<circle class="sgs" cx="104" cy="86" r="5"/>' +
    // Giant brass gramophone horn emitting bubbles, wavy staff lines, and tiny gear-notes
    '<polygon class="ocs" points="146,160 226,112 226,198 146,174"/>' +
    '<ellipse class="p" cx="226" cy="155" rx="14" ry="43"/>' +
    '<ellipse class="oc" cx="226" cy="155" rx="9" ry="30"/>' +
    '<path class="d" d="M238 134Q268 118 294 128M238 156Q272 146 300 156M238 176Q266 172 290 182"/>' +
    '<g class="p"><circle cx="256" cy="112" r="10"/><circle cx="282" cy="96" r="7"/><circle cx="268" cy="148" r="8"/></g>' +
    '<g class="f"><circle cx="256" cy="112" r="3.5"/><path d="M259 112V98L266 95"/><circle cx="282" cy="96" r="2.5"/></g>' +
    // Earnest acoustic engineer with oversized stethoscope listening intently
    '<g class="p">' +
    '<circle cx="328" cy="134" r="13"/>' +
    '<path d="M312 149H344L348 214H308Z"/>' +
    '<circle cx="278" cy="168" r="11"/>' +
    '</g>' +
    '<circle class="sgs" cx="278" cy="168" r="6"/>' +
    '<path class="k" d="M318 144Q304 176 289 168M338 144Q352 178 326 196M312 166L288 168M318 214V246M336 214V246"/>' +
    '<g class="f"><circle cx="323" cy="133" r="1.8"/><circle cx="331" cy="133" r="1.8"/></g>',

  // 09: 2006 火星沟壑与行星水史 — Six-wheeled vintage Mars rover with magnifier finding an English teapot & starry puddle in crater gully while raincloud holds umbrella
  'bespoke:no003-09':
    '<g filter="url(#wb)">' +
    '<ellipse class="oc" cx="196" cy="194" rx="158" ry="66"/>' +
    '<ellipse class="bl" cx="268" cy="108" rx="76" ry="52"/>' +
    '<ellipse class="sg" cx="116" cy="118" rx="64" ry="44"/>' +
    '</g>' +
    // Mars crater horizon & gully channels
    '<path class="k" d="M22 186Q108 158 192 176T378 168"/>' +
    '<path class="h" d="M48 206Q134 192 212 204T354 196M224 178Q246 206 258 228M244 176Q268 202 284 224"/>' +
    // Star-reflecting puddle & solitary English porcelain teapot
    '<ellipse class="bls" cx="282" cy="236" rx="58" ry="16"/>' +
    '<polygon class="p" points="266,236 268,231 270,236 275,237 270,239 268,244 266,239 261,237"/>' +
    '<g class="p">' +
    '<ellipse cx="304" cy="216" rx="18" ry="14"/>' +
    '<path d="M320 212C332 210 332 224 318 222"/>' +
    '<path d="M286 216L272 206L276 202L289 210"/>' +
    '<ellipse cx="304" cy="202" rx="10" ry="3.5"/>' +
    '</g>' +
    '<circle class="ocs" cx="304" cy="197" r="3.5"/>' +
    // Vintage 6-wheeled Mars rover holding brass magnifying glass
    '<g class="p">' +
    '<rect x="76" y="176" width="84" height="36" rx="5"/>' +
    '<rect x="86" y="138" width="24" height="16" rx="3"/>' +
    '<circle cx="88" cy="226" r="10"/><circle cx="118" cy="228" r="10"/><circle cx="148" cy="226" r="10"/>' +
    '<circle cx="212" cy="186" r="18"/>' +
    '</g>' +
    '<polygon class="sgs" points="64,174 174,174 162,162 76,162"/>' +
    '<circle class="bl" cx="212" cy="186" r="13"/>' +
    '<path class="k" d="M98 176V154M160 190L196 186M88 212V216M118 212V218M148 212V216"/>' +
    '<g class="f"><circle cx="94" cy="146" r="2.2"/><circle cx="104" cy="146" r="2.2"/><circle cx="88" cy="226" r="3"/><circle cx="118" cy="228" r="3"/><circle cx="148" cy="226" r="3"/></g>' +
    // Absurdist Mars raincloud solemnly holding an umbrella over itself
    '<path class="p" d="M254 114C244 114 240 100 250 96C254 82 274 80 284 90C294 82 314 88 312 102C322 106 316 118 304 118H256Z"/>' +
    '<path class="ocs" d="M254 74A32 24 0 0 1 318 74Z"/>' +
    '<path class="k" d="M286 74V112Q286 120 293 118"/><path class="t" d="M264 126L261 136M278 126L275 136M292 126L289 136"/>',

  // 10: 2018 逃逸环路与应激记忆 — Lab-coated detective examining open pocket-watch labyrinth where helmeted mouse pulls brass alarm bell rolling checker pieces
  'bespoke:no003-10':
    '<g filter="url(#wb)">' +
    '<ellipse class="sg" cx="206" cy="154" rx="92" ry="78"/>' +
    '<ellipse class="oc" cx="84" cy="168" rx="58" ry="52"/>' +
    '<ellipse class="bl" cx="322" cy="176" rx="58" ry="48"/>' +
    '</g>' +
    '<path class="h" d="M24 252Q200 244 376 252"/>' +
    // Open giant brass pocket-watch labyrinth
    '<circle class="ocs" cx="204" cy="156" r="76"/>' +
    '<circle class="p" cx="204" cy="156" r="66"/>' +
    '<rect class="ocs" x="196" y="64" width="16" height="16" rx="3"/>' +
    '<circle class="k" cx="204" cy="56" r="9"/>' +
    // Maze walls inside the watch
    '<path class="k" d="M164 120H244V192H164V138H226V176H182V154H208"/>' +
    // Tiny helmeted mouse pulling brass alarm cord inside maze
    '<g class="p"><ellipse cx="204" cy="166" rx="11" ry="8"/><circle cx="195" cy="159" r="5"/></g>' +
    '<path class="sgs" d="M189 158A7 7 0 0 1 201 158Z"/>' +
    '<circle class="f" cx="194" cy="160" r="1.5"/>' +
    '<path class="k" d="M215 166Q224 166 226 160M202 158L222 140"/>' +
    // Brass alarm bell mounted on right rim ringing out checker pieces
    '<circle class="ocs" cx="290" cy="120" r="20"/>' +
    '<circle class="f" cx="290" cy="120" r="4"/>' +
    '<path class="k" d="M266 138L278 128M306 94L316 86M314 114H328M312 132L324 140"/>' +
    '<g class="p"><ellipse cx="328" cy="172" rx="14" ry="7"/><ellipse cx="348" cy="196" rx="14" ry="7"/><ellipse cx="326" cy="222" rx="14" ry="7"/></g>' +
    '<g class="sgs"><ellipse cx="328" cy="168" rx="14" ry="6"/><ellipse cx="326" cy="218" rx="14" ry="6"/></g>' +
    '<ellipse class="ocs" cx="348" cy="192" rx="14" ry="6"/>' +
    '<path class="d" d="M308 138Q332 154 328 164M336 178Q352 184 348 190"/>' +
    // Lab-coated detective with deerstalker hat studying the watch circuit
    '<g class="p">' +
    '<circle cx="72" cy="134" r="13"/>' +
    '<path d="M56 149H88L94 222H50Z"/>' +
    '</g>' +
    '<path class="sgs" d="M56 125Q72 110 88 125Z"/>' +
    '<path class="k" d="M88 162L122 154M62 222V248M82 222V248M72 149V222"/>' +
    '<circle class="f" cx="77" cy="133" r="1.8"/>',

  // 11: 2026 超轻暗物质与超低轨推进 — Mustachioed copper VLEO satellite scooping air molecules with butterfly net above tabletop physicist bowing dark-matter violin string to stars
  'bespoke:no003-11':
    '<g filter="url(#wb)">' +
    '<ellipse class="bl" cx="198" cy="96" rx="154" ry="60"/>' +
    '<ellipse class="sg" cx="288" cy="206" rx="76" ry="48"/>' +
    '<ellipse class="oc" cx="106" cy="202" rx="68" ry="46"/>' +
    '</g>' +
    // Upper atmosphere curved horizon
    '<path class="d" d="M24 148Q200 120 376 148"/>' +
    // Mustachioed vintage copper VLEO satellite with solar wings & butterfly net
    '<g class="ocs">' +
    '<rect x="160" y="64" width="66" height="42" rx="8"/>' +
    '<rect x="108" y="72" width="44" height="24" rx="2"/>' +
    '<rect x="234" y="72" width="44" height="24" rx="2"/>' +
    '</g>' +
    '<path class="k" d="M152 84H160M226 84H234M122 72V96M136 72V96M248 72V96M262 72V96"/>' +
    // Satellite eyes & Victorian handlebar mustache
    '<g class="p"><circle cx="182" cy="80" r="5"/><circle cx="204" cy="80" r="5"/></g>' +
    '<g class="f"><circle cx="182" cy="80" r="2"/><circle cx="204" cy="80" r="2"/></g>' +
    '<path class="k" d="M174 94Q184 88 193 93Q202 88 212 94"/>' +
    // Butterfly net scooping air molecules in front + ion plume behind
    '<path class="k" d="M226 98L282 114"/>' +
    '<ellipse class="p" cx="294" cy="116" rx="12" ry="18" transform="rotate(15 294 116)"/>' +
    '<path class="sgs" d="M298 100Q336 106 328 124Q314 134 290 132Z"/>' +
    '<g class="p"><circle cx="338" cy="108" r="4"/><circle cx="352" cy="118" r="3.5"/><circle cx="344" cy="94" r="3"/></g>' +
    '<polygon class="bls" points="160,76 116,108 122,120 160,94"/>' +
    // Below: Tabletop quantum lab with atomic clock & physicist bowing dark-matter string to star
    '<path class="p" d="M44 216H356V228H44Z"/><path class="k" d="M64 228V254M336 228V254"/>' +
    '<g class="p"><rect x="70" y="176" width="54" height="40" rx="4"/><circle cx="97" cy="196" r="14"/><circle cx="242" cy="174" r="12"/><path d="M228 188H256L260 216H224Z"/></g>' +
    '<path class="k" d="M97 196V186M97 196L105 198M228 196L190 184M256 196L284 188"/>' +
    '<path class="d" d="M192 216Q186 154 200 106M196 216Q204 156 192 106"/>' +
    '<path class="k" d="M168 186L222 174"/>' +
    '<polygon class="ocs" points="74,48 77,56 85,56 79,61 81,69 74,64 67,69 69,61 63,56 71,56"/>' +
    '<polygon class="sgs" points="324,42 326,48 332,48 327,52 329,58 324,54 319,58 321,52 316,48 322,48"/>',

  // 12: NOW 无聊彼岸、公域与图书馆 — Serene arch library built of open hardcovers & hourglasses; outside a bow-tied wind-up parrot lectures into megaphone while quiet reader sits under a luminous calm cloud
  'bespoke:no003-12':
    '<g filter="url(#wb)">' +
    '<ellipse class="sg" cx="256" cy="148" rx="98" ry="82"/>' +
    '<ellipse class="oc" cx="96" cy="174" rx="64" ry="52"/>' +
    '<ellipse class="bl" cx="258" cy="84" rx="64" ry="38"/>' +
    '</g>' +
    '<path class="h" d="M24 252Q200 244 376 252"/>' +
    // Arched public library built of stacked books & reading lamp
    '<path class="p" d="M174 246V128C174 68 342 68 342 128V246Z"/>' +
    '<path class="sg" d="M190 246V132C190 86 326 86 326 132V246Z"/>' +
    // Pillars formed by stacked books
    '<g class="ocs"><rect x="166" y="216" width="32" height="14" rx="2"/><rect x="168" y="188" width="28" height="14" rx="2"/><rect x="318" y="202" width="32" height="14" rx="2"/></g>' +
    '<g class="sgs"><rect x="168" y="230" width="30" height="16" rx="2"/><rect x="166" y="202" width="32" height="14" rx="2"/><rect x="316" y="230" width="34" height="16" rx="2"/><rect x="318" y="188" width="30" height="14" rx="2"/></g>' +
    '<g class="bls"><rect x="316" y="216" width="34" height="14" rx="2"/></g>' +
    // Quiet reader inside arch turning pages under a calm glowing cloud & hourglass
    '<g class="p">' +
    '<circle cx="256" cy="160" r="12"/>' +
    '<path d="M240 176H272L276 226H236Z"/>' +
    '<path d="M226 196L256 202L286 196V218L256 224L226 218Z"/>' +
    '<path d="M234 114C226 114 224 102 232 98C236 86 254 84 262 92C270 86 286 90 284 102C292 106 286 116 276 116H236Z"/>' +
    '</g>' +
    '<path class="t" d="M256 202V224M244 122V130M256 120V132M268 122V130M250 160H254M258 160H262"/>' +
    '<path class="k" d="M226 226H286M242 226V246M270 226V246"/>' +
    // Outside on left: bow-tied wind-up parrot lecturing frantically into megaphone
    '<g class="ocs">' +
    '<path d="M62 198C58 168 74 146 92 150C108 154 112 178 102 204C92 218 68 216 62 198Z"/>' +
    '<polygon points="104,162 120,166 104,174"/>' +
    '</g>' +
    '<circle class="p" cx="92" cy="162" r="4.5"/><circle class="f" cx="93" cy="162" r="2"/>' +
    '<path class="sgs" d="M78 180L88 185L98 180V190L88 185L78 190Z"/>' +
    // Wind-up key on parrot's back
    '<path class="k" d="M62 178H46M46 178C38 168 38 188 46 178M46 178C54 168 54 188 46 178M76 214V246M92 214V246"/>' +
    // Megaphone blasting chatter away from the quiet arch
    '<polygon class="bls" points="116,162 154,142 154,186 116,172"/>' +
    '<path class="t" d="M158 152L166 146M158 164H168M158 176L166 182"/>',
};

const MODULAR_ACTORS: Record<HistoryRailActor, string> = {
  alchemist:
    '<g class="p"><circle cx="94" cy="126" r="14"/><path d="M74 142L94 138L114 142L122 226H66Z"/></g>' +
    '<path class="ocs" d="M78 114Q94 84 110 114Z"/><circle class="t" cx="100" cy="126" r="5"/>' +
    '<path class="k" d="M112 156L154 148M80 226V246M106 226V246"/>',
  philosopher:
    '<g class="p"><circle cx="96" cy="124" r="14"/><path d="M74 140L96 136L118 140L124 226H68Z"/></g>' +
    '<path class="sgs" d="M78 150L116 164L112 224H74Z"/><path class="t" d="M88 136Q96 148 104 136"/>' +
    '<path class="k" d="M114 156L152 146M84 226V246M108 226V246"/>',
  captain:
    '<g class="p"><circle cx="94" cy="128" r="14"/><path d="M76 144H112L118 222H70Z"/></g>' +
    '<path class="f" d="M72 118Q94 100 116 118Z"/><path class="ocs" d="M86 144H102V178H86Z"/>' +
    '<path class="k" d="M112 158L152 148M82 222V246M106 222V246"/>',
  banker:
    '<g class="p"><circle cx="94" cy="130" r="14"/><path d="M76 146H112L116 218H72Z"/></g>' +
    '<g class="f"><rect x="82" y="100" width="24" height="18"/><rect x="74" y="116" width="40" height="4"/></g>' +
    '<circle class="ocs" cx="144" cy="160" r="12"/><path class="k" d="M112 162L134 160M84 218V246M104 218V246"/>',
  'judge-cat':
    '<g class="p"><path d="M68 214C68 172 86 156 104 156C122 156 132 178 132 214Z"/>' +
    '<path d="M80 148L84 122L96 136H110L122 122L126 148C128 160 120 170 103 170C86 170 78 160 80 148Z"/></g>' +
    '<g class="f"><circle cx="95" cy="150" r="2.2"/><circle cx="111" cy="150" r="2.2"/></g>' +
    '<path class="k" d="M68 206Q48 188 56 164M84 214V246M116 214V246M126 176L154 164"/>',
  scholar:
    '<g class="p"><circle cx="94" cy="126" r="14"/><path d="M74 142L94 138L114 142L122 222H66Z"/></g>' +
    '<polygon class="f" points="72,112 94,102 116,112 94,120"/><path class="t" d="M114 112V128"/>' +
    '<path class="k" d="M112 158L152 152M82 222V246M106 222V246"/>',
  director:
    '<g class="p"><circle cx="94" cy="130" r="14"/><path d="M76 146H112L116 220H72Z"/><rect x="130" y="144" width="28" height="22" rx="2"/></g>' +
    '<path class="ocs" d="M74 120Q92 100 116 116Q100 126 74 120Z"/><rect class="f" x="130" y="144" width="28" height="6"/>' +
    '<path class="k" d="M112 162L130 156M84 220V246M104 220V246"/>',
  robot:
    '<g class="p"><rect x="70" y="100" width="48" height="36" rx="7"/><rect x="64" y="140" width="60" height="64" rx="6"/></g>' +
    '<circle class="ocs" cx="94" cy="84" r="6"/><g class="f"><circle cx="84" cy="116" r="3"/><circle cx="104" cy="116" r="3"/></g>' +
    '<rect class="bls" x="78" y="156" width="32" height="16" rx="2"/><path class="k" d="M94 100V90M80 204V246M108 204V246M124 162L154 154"/>',
  rover:
    '<g class="p"><rect x="56" y="170" width="84" height="38" rx="6"/><rect x="68" y="132" width="24" height="16" rx="3"/>' +
    '<circle cx="70" cy="224" r="11"/><circle cx="98" cy="226" r="11"/><circle cx="126" cy="224" r="11"/></g>' +
    '<polygon class="sgs" points="48,168 148,168 138,156 58,156"/><path class="k" d="M80 170V148M140 184L168 176"/>',
  detective:
    '<g class="p"><circle cx="92" cy="128" r="14"/><path d="M74 144H110L116 220H68Z"/><circle cx="144" cy="148" r="14"/></g>' +
    '<path class="sgs" d="M74 118Q92 102 110 118Z"/><circle class="bl" cx="144" cy="148" r="9"/>' +
    '<path class="k" d="M110 160L132 152M80 220V246M104 220V246"/>',
  physicist:
    '<g class="p"><circle cx="94" cy="126" r="14"/><path d="M74 142H114L118 220H70Z"/></g>' +
    '<g class="sgs"><rect x="82" y="121" width="11" height="8" rx="3"/><rect x="96" y="121" width="11" height="8" rx="3"/></g>' +
    '<path class="k" d="M114 158L154 148M82 220V246M106 220V246M70 160L54 180"/>',
  reader:
    '<g class="p"><circle cx="94" cy="134" r="14"/><path d="M76 150H112L116 220H72Z"/><path d="M98 168L130 162V194L98 200Z"/></g>' +
    '<path class="sgs" d="M130 162L156 168V200L130 194Z"/><path class="k" d="M84 220V246M104 220V246"/>',
  goose:
    '<g class="p"><path d="M58 204C58 178 86 168 110 176C128 182 136 202 120 218C100 232 62 226 58 204Z"/>' +
    '<path d="M104 184C112 152 112 118 92 110C80 106 72 114 78 126C84 134 92 142 90 174Z"/></g>' +
    '<path class="ocs" d="M106 114L130 118L106 124Z"/><circle class="f" cx="94" cy="116" r="2.2"/>' +
    '<path class="k" d="M84 224L78 246M102 224L108 246"/>',
  musician:
    '<g class="p"><circle cx="94" cy="126" r="14"/><path d="M76 142H112L116 220H72Z"/></g>' +
    '<path class="f" d="M84 146L94 152L104 146V156L94 152L84 156Z"/>' +
    '<path class="k" d="M112 156L154 132M76 160L54 144M82 220V246M106 220V246"/>',
  bureaucrat:
    '<g class="p"><circle cx="94" cy="128" r="14"/><path d="M76 144H112L116 220H72Z"/><rect x="130" y="150" width="24" height="18" rx="2"/></g>' +
    '<path class="f" d="M76 118H112C112 102 76 102 76 118Z"/><path class="k" d="M112 160L136 158M84 220V246M104 220V246"/>',
  historian:
    '<g class="p"><circle cx="94" cy="128" r="14"/><path d="M76 144H112L116 220H72Z"/><rect x="128" y="144" width="26" height="36" rx="4"/></g>' +
    '<path class="ocs" d="M74 120Q94 102 114 120Z"/><path class="t" d="M134 156H148M134 166H148"/>' +
    '<path class="k" d="M112 160L132 158M84 220V246M104 220V246"/>',
};

const MODULAR_PROPS: Record<HistoryRailProp, string> = {
  prism:
    '<polygon class="p" points="222,226 276,118 330,226"/><polygon class="bls" points="298,162 368,144 368,176 306,178"/>' +
    '<path class="d" d="M174 164L248 164"/><path class="k" d="M276 226V246M250 246H302"/>',
  pedestal:
    '<rect class="p" x="234" y="158" width="84" height="86" rx="3"/><rect class="sgs" x="224" y="144" width="104" height="16" rx="2"/>' +
    '<ellipse class="ocs" cx="276" cy="118" rx="24" ry="20"/><circle class="f" cx="282" cy="114" r="2.5"/>',
  clipper:
    '<path class="p" d="M196 206H348L326 238H218Z"/><polygon class="ocs" points="274,98 274,202 332,180"/>' +
    '<polygon class="sgs" points="266,116 266,202 216,184"/><path class="t" d="M186 244Q228 232 270 244T358 244"/>',
  trolley:
    '<polygon class="p" points="212,148 338,148 320,214 226,214"/><circle class="p" cx="242" cy="232" r="11"/><circle class="p" cx="308" cy="232" r="11"/>' +
    '<circle class="ocs" cx="266" cy="154" r="24"/><circle class="sgs" cx="308" cy="144" r="12"/><path class="k" d="M220 180H328M256 148V214M294 148V214"/>',
  scales:
    '<path class="k" d="M276 110V242M242 242H310M214 124L338 146"/><path class="t" d="M214 124L200 176M214 124L228 176M338 146L324 198M338 146L352 198"/>' +
    '<path class="ocs" d="M192 176Q214 194 236 176Z"/><path class="sgs" d="M316 198Q338 216 360 198Z"/>',
  mirror:
    '<ellipse class="p" cx="276" cy="154" rx="46" ry="66"/><ellipse class="bl" cx="276" cy="154" rx="36" ry="54"/>' +
    '<path class="k" d="M276 220V246M246 246H306"/><polygon class="ocs" points="276,120 294,154 276,184 258,154"/>',
  miniature:
    '<polygon class="ocs" points="244,228 276,102 308,228"/><rect class="p" x="202" y="196" width="34" height="32"/>' +
    '<rect class="sgs" x="314" y="202" width="42" height="26"/><path class="k" d="M192 228H364M276 86V102"/>',
  gramophone:
    '<rect class="p" x="218" y="196" width="76" height="46" rx="4"/><polygon class="ocs" points="256,164 342,108 342,202 256,178"/>' +
    '<ellipse class="p" cx="342" cy="155" rx="12" ry="47"/><path class="k" d="M256 178V196"/>',
  teapot:
    '<ellipse class="p" cx="276" cy="186" rx="44" ry="34"/><path class="p" d="M318 176C344 172 344 202 314 198"/>' +
    '<path class="p" d="M234 186L204 162L214 154L240 174"/><ellipse class="ocs" cx="276" cy="152" rx="22" ry="7"/><circle class="sgs" cx="276" cy="142" r="7"/>',
  labyrinth:
    '<circle class="ocs" cx="276" cy="162" r="64"/><circle class="p" cx="276" cy="162" r="54"/>' +
    '<path class="k" d="M242 132H310V192H242V148H294V178H258V162H280"/><circle class="sgs" cx="276" cy="162" r="7"/>',
  satellite:
    '<rect class="ocs" x="242" y="124" width="68" height="44" rx="8"/><rect class="bls" x="192" y="132" width="42" height="26" rx="2"/>' +
    '<rect class="bls" x="318" y="132" width="42" height="26" rx="2"/><path class="k" d="M234 146H242M310 146H318M276 168V242"/>',
  'arch-library':
    '<path class="p" d="M206 244V136C206 86 346 86 346 136V244Z"/><rect class="sgs" x="228" y="196" width="96" height="18" rx="2"/>' +
    '<rect class="ocs" x="234" y="174" width="84" height="18" rx="2"/><rect class="bls" x="244" y="152" width="64" height="18" rx="2"/>',
  hourglass:
    '<path class="k" d="M232 96H320M232 242H320"/><path class="p" d="M242 96L276 169L242 242H310L276 169L310 96Z"/>' +
    '<polygon class="ocs" points="254,238 298,238 276,202"/><polygon class="sgs" points="256,108 296,108 276,140"/>',
  telescope:
    '<path class="k" d="M276 172L244 244M276 172L308 244"/><polygon class="sgs" points="200,162 332,118 340,144 206,178"/>' +
    '<circle class="ocs" cx="350" cy="112" r="12"/>',
  typewriter:
    '<rect class="p" x="236" y="96" width="80" height="64" rx="3"/><path class="t" d="M250 116H302M250 132H292M250 148H304"/>' +
    '<path class="sgs" d="M216 160H336L348 232H204Z"/><g class="p"><circle cx="242" cy="198" r="6"/><circle cx="266" cy="198" r="6"/><circle cx="290" cy="198" r="6"/><circle cx="314" cy="198" r="6"/></g>',
  globe:
    '<circle class="p" cx="276" cy="154" r="58"/><path class="sgs" d="M242 134Q268 120 294 136Q284 166 254 170Z"/>' +
    '<path class="t" d="M218 154H334M276 96V212"/><path class="k" d="M276 212V244M244 244H308"/>',
};

const MODULAR_TWISTS: Record<HistoryRailTwist, string> = {
  clouds:
    '<path class="p" d="M156 76C146 76 142 62 152 58C156 44 176 42 186 52C198 44 218 50 216 64C226 68 220 80 208 80H158Z"/><path class="d" d="M186 82V114"/>',
  orbit:
    '<ellipse class="d" cx="204" cy="84" rx="92" ry="26" transform="rotate(-12 204 84)"/><circle class="sgs" cx="282" cy="64" r="8"/><circle class="ocs" cx="128" cy="100" r="6"/>',
  curtain:
    '<path class="sgs" d="M20 28Q62 78 36 162Q22 106 20 28Z"/><path class="ocs" d="M380 28Q338 78 364 162Q378 106 380 28Z"/>',
  'rain-umbrella':
    '<path class="ocs" d="M160 64A32 22 0 0 1 224 64Z"/><path class="k" d="M192 64V94Q192 102 198 100"/>' +
    '<path class="t" d="M168 78L164 90M182 78L178 90M204 78L200 90M216 78L212 90"/>',
  stars:
    '<polygon class="ocs" points="184,38 188,50 200,50 190,58 194,70 184,62 174,70 178,58 168,50 180,50"/>' +
    '<path class="t" d="M142 56V68M136 62H148M236 48V60M230 54H242"/>',
  'paper-planes':
    '<polygon class="p" points="154,54 202,40 172,72"/><polygon class="p" points="232,68 276,58 248,86"/>' +
    '<path class="d" d="M116 74Q144 64 168 56M206 86Q226 78 248 72"/>',
  bubbles:
    '<g class="p"><circle cx="164" cy="68" r="14"/><circle cx="198" cy="52" r="10"/><circle cx="228" cy="74" r="8"/></g>' +
    '<path class="t" d="M158 64Q162 58 168 62"/>',
  'floating-hand':
    '<path class="p" d="M174 28V68C174 80 212 80 212 68V28"/><path class="k" d="M184 74V54M194 76V52M204 74V56"/>',
  stairs:
    '<path class="k" d="M150 96H172V80H194V64H216V48H238"/><path class="d" d="M150 96L238 48"/>',
  clockwork:
    '<circle class="ocs" cx="176" cy="64" r="18"/><circle class="p" cx="176" cy="64" r="6"/>' +
    '<circle class="sgs" cx="212" cy="78" r="13"/><circle class="p" cx="212" cy="78" r="4"/>',
  spotlight:
    '<polygon class="oc" points="200,22 126,246 274,246"/><path class="d" d="M200,22L126,246M200,22L274,246"/>',
  birds:
    '<path class="k" d="M144 64Q154 52 164 64Q174 52 184 64M212 52Q220 42 228 52Q236 42 244 52"/>',
};

export function parseHistoryRailScene(raw?: string): {
  actor: HistoryRailActor;
  prop: HistoryRailProp;
  twist: HistoryRailTwist;
} | null {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw
    .trim()
    .toLowerCase()
    .split(/[:/|,\s]+/)
    .filter(Boolean);
  if (parts.length < 3) return null;
  const [actor, prop, twist] = parts;
  if (ACTOR_SET.has(actor) && PROP_SET.has(prop) && TWIST_SET.has(twist)) {
    return {
      actor: actor as HistoryRailActor,
      prop: prop as HistoryRailProp,
      twist: twist as HistoryRailTwist,
    };
  }
  return null;
}

/**
 * Renders a standalone 4:3 (800x600) pure-white-paper pen-and-watercolor SVG file
 * for a given History Rail era scene token or bespoke ID.
 */
export function renderHistoryRailArtSvg(opts: {
  scene: string;
  seed?: string;
  title?: string;
}): string {
  const sceneKey = String(opts.scene || '').trim();
  let body = BESPOKE_HISTORY_SCENES[sceneKey];

  if (!body) {
    const parsed = parseHistoryRailScene(sceneKey);
    const h = fnvHash(`${sceneKey}::${opts.seed || ''}::${opts.title || ''}`);
    const actor: HistoryRailActor =
      parsed?.actor ?? HISTORY_RAIL_ACTORS[h % HISTORY_RAIL_ACTORS.length];
    const prop: HistoryRailProp =
      parsed?.prop ?? HISTORY_RAIL_PROPS[(h >>> 4) % HISTORY_RAIL_PROPS.length];
    const twist: HistoryRailTwist =
      parsed?.twist ?? HISTORY_RAIL_TWISTS[(h >>> 9) % HISTORY_RAIL_TWISTS.length];

    const cx1 = 96 + (h % 44);
    const cy1 = 148 + ((h >>> 3) % 36);
    const cx2 = 256 + ((h >>> 6) % 44);
    const cy2 = 138 + ((h >>> 8) % 42);
    const washClasses = ['sg', 'oc', 'bl'] as const;
    const w1 = washClasses[h % 3];
    const w2 = washClasses[(h + 1) % 3];
    const w3 = washClasses[(h + 2) % 3];
    const groundY = 242 + ((h >>> 12) % 8);

    body =
      `<g filter="url(#wb)">` +
      `<ellipse class="${w1}" cx="${cx1}" cy="${cy1}" rx="78" ry="62"/>` +
      `<ellipse class="${w2}" cx="${cx2}" cy="${cy2}" rx="86" ry="66"/>` +
      `<ellipse class="${w3}" cx="200" cy="222" rx="136" ry="28"/>` +
      `</g>` +
      `<path class="h" d="M28 ${groundY + 6}Q200 ${groundY - 2} 372 ${groundY + 6}"/>` +
      MODULAR_TWISTS[twist] +
      MODULAR_ACTORS[actor] +
      MODULAR_PROPS[prop];
  }

  const label = escapeXml(opts.title || sceneKey || 'History Rail Illustration');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 400 300" role="img" aria-label="${label}">` +
    `<defs>` +
    `<style>${SVG_STYLES}</style>` +
    `<filter id="wb" x="-15%" y="-15%" width="130%" height="130%"><feGaussianBlur stdDeviation="5.5"/></filter>` +
    `<filter id="ink" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.25" xChannelSelector="R" yChannelSelector="G"/></filter>` +
    `</defs>` +
    `<rect width="400" height="300" fill="#FFFFFF"/>` +
    `<g filter="url(#ink)">${body}</g>` +
    `</svg>`
  );
}
