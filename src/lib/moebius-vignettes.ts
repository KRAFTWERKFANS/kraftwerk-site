/**
 * Franco-Belgian Ligne Claire / Moebius Editorial Spot Vignettes (`viewBox="0 0 300 224"`, exact 1200:896)
 *
 * Strictly locked to the reference periodical palette:
 * - Warm cream paper:  #F6F1E6
 * - Crisp ink line:    #1F1B17 (1.0–1.2px)
 * - Pale turquoise:    #9DCAD8
 * - Warm ochre:        #D8AD73
 * - Terracotta rust:   #C45334
 * - Warm stone grey:   #8D867B
 *
 * Rendered via per-page <svg><symbol> sprite reuse so 120/120 picks carry cohesive
 * Moebius ligne claire spot illustrations while keeping dist/index.html <= 180 KB.
 */

import { normalizeDomainId, type DomainId } from './categories';
import type { CuratedPick } from './picks';

export interface MoebiusVignette {
  id: string;
  domain: DomainId | 'bespoke';
  alt: string;
  body: string;
}

const INK = '#1F1B17';
const PAPER = '#F6F1E6';
const TURQ = '#9DCAD8';
const OCHRE = '#D8AD73';
const RUST = '#C45334';
const STONE = '#8D867B';
const SLATE = '#5B7D8C';
const IVORY = '#FBF7EE';

const VIGNETTES: readonly MoebiusVignette[] = [
  // ── Bespoke NO. 003 Featured Picks (until AI PNGs arrive via item 25 / Worker) ──
  {
    id: 'mb-v-schutz',
    domain: 'bespoke',
    alt: '墨比斯清线小品：两位戴同款圆顶礼帽的镜面维也纳绅士隔圆桌庄重换帽，头顶漂浮微缩日常小屋与黄铜怀表气泡',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 Q150 184 252 188" stroke="${INK}" stroke-width="1" fill="none" opacity="0.65"/>
      <path d="M96 194 H204" stroke="${STONE}" stroke-width="0.7" fill="none" opacity="0.5"/>
      <!-- Floating turquoise thought bubbles: miniature everyday house & pocket watch -->
      <circle cx="116" cy="54" r="24" fill="${TURQ}" fill-opacity="0.34" stroke="${INK}" stroke-width="1" stroke-dasharray="3 2"/>
      <path d="M104 58 L116 46 L128 58 V68 H104 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <path d="M101 58 L116 44 L131 58" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <rect x="113" y="61" width="6" height="7" fill="${PAPER}" stroke="${INK}" stroke-width="0.9"/>
      <circle cx="186" cy="56" r="21" fill="${TURQ}" fill-opacity="0.34" stroke="${INK}" stroke-width="1" stroke-dasharray="3 2"/>
      <circle cx="186" cy="57" r="11" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <circle cx="186" cy="57" r="8.2" fill="${IVORY}" stroke="${INK}" stroke-width="0.8"/>
      <path d="M186 57 V51 M186 57 L191 59 M183 44 H189" stroke="${INK}" stroke-width="0.95"/>
      <circle cx="132" cy="82" r="2.5" fill="${TURQ}" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="168" cy="82" r="2.5" fill="${TURQ}" stroke="${INK}" stroke-width="0.8"/>
      <!-- Minimalist round Viennese cafe table -->
      <ellipse cx="150" cy="146" rx="28" ry="6.5" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M150 152.5 V186 M136 186 Q150 181 164 186" stroke="${INK}" stroke-width="1.15" fill="none"/>
      <path d="M144 143 H156 L154 137 H146 Z" fill="${TURQ}" stroke="${INK}" stroke-width="0.9"/>
      <!-- Left mirror gentleman -->
      <path d="M74 186 V158 H96 V186" stroke="${INK}" stroke-width="1.1" fill="none"/>
      <path d="M72 158 H100" stroke="${INK}" stroke-width="1.15"/>
      <path d="M84 158 L80 120 Q82 110 94 110 L106 112 L104 158 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M88 124 L94 152 M94 124 L98 152" stroke="${INK}" stroke-width="0.6" opacity="0.45"/>
      <circle cx="96" cy="100" r="9.5" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M99 98 H103 M99 103 H103" stroke="${INK}" stroke-width="0.9"/>
      <path d="M104 122 L134 112" stroke="${INK}" stroke-width="1.2" fill="none"/>
      <!-- Exchanged bowler hat A (left to right) -->
      <path d="M126 108 Q138 94 148 108 Z" fill="${INK}" stroke="${INK}" stroke-width="1"/>
      <path d="M122 108 H152" stroke="${INK}" stroke-width="1.2"/>
      <!-- Right mirror gentleman -->
      <path d="M226 186 V158 H204 V186" stroke="${INK}" stroke-width="1.1" fill="none"/>
      <path d="M200 158 H228" stroke="${INK}" stroke-width="1.15"/>
      <path d="M216 158 L220 120 Q218 110 206 110 L194 112 L196 158 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M212 124 L206 152 M206 124 L202 152" stroke="${INK}" stroke-width="0.6" opacity="0.45"/>
      <circle cx="204" cy="100" r="9.5" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M197 98 H201 M197 103 H201" stroke="${INK}" stroke-width="0.9"/>
      <path d="M196 124 L166 128" stroke="${INK}" stroke-width="1.2" fill="none"/>
      <!-- Exchanged bowler hat B (right to left) -->
      <path d="M154 126 Q165 113 176 126 Z" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <path d="M150 126 H180" stroke="${INK}" stroke-width="1.2"/>
    `,
  },
  {
    id: 'mb-v-mars-water',
    domain: 'bespoke',
    alt: '墨比斯清线小品：背负古董黄铜潜水钟的沙漠陆龟举放大镜与茶杯，惊叹凝视铁锈红火星岩缝冒出的亮松石蓝水流',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M40 184 Q152 179 260 185" stroke="${INK}" stroke-width="1" fill="none" opacity="0.68"/>
      <!-- Terracotta Martian rock with bright turquoise water ribbon -->
      <path d="M188 182 L198 118 L216 102 L242 114 L252 182 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M216 102 L222 182 M204 134 L214 132 M228 140 L244 144" stroke="${INK}" stroke-width="0.8" opacity="0.65"/>
      <path d="M212 132 Q196 146 196 164 Q196 178 176 184 Q162 188 148 186 Q166 193 190 190 Q207 187 210 166 Q210 148 216 136 Z" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <path d="M168 187 H186 M202 152 V165" stroke="${IVORY}" stroke-width="0.85" opacity="0.9"/>
      <!-- Earnest desert tortoise carrying antique brass diving bell -->
      <path d="M62 162 Q68 118 112 118 Q150 118 156 162 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M84 124 L92 160 M112 118 V160 M136 126 L130 160 M70 142 H150" stroke="${INK}" stroke-width="0.75" opacity="0.55"/>
      <path d="M68 162 L64 182 H78 L80 164 M134 162 L138 182 H152 L148 162" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <!-- Brass diving bell strapped to shell -->
      <path d="M96 118 V92 Q96 76 112 76 Q128 76 128 92 V118 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="112" cy="96" r="7.5" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <path d="M108 96 H116 M112 92 V100 M104 76 H120 M112 68 V76" stroke="${INK}" stroke-width="0.9"/>
      <path d="M92 118 H132" stroke="${RUST}" stroke-width="2.2"/>
      <!-- Tortoise neck, head & spectacles -->
      <path d="M150 150 Q168 146 172 134 Q175 124 166 120 Q157 118 154 128 L146 140" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="166" cy="127" r="2.2" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
      <!-- Brass magnifying glass + tiny teacup -->
      <path d="M156 154 L176 146" stroke="${INK}" stroke-width="1.2"/>
      <circle cx="184" cy="142" r="9.5" fill="${TURQ}" fill-opacity="0.45" stroke="${INK}" stroke-width="1.2"/>
      <path d="M180 139 Q184 136 188 139" stroke="${IVORY}" stroke-width="1" fill="none"/>
      <path d="M74 176 H88 L86 184 H76 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.95"/>
    `,
  },

  // ── 01 Art & Music (3) ──
  {
    id: 'mb-v-art-01',
    domain: 'art-music',
    alt: '墨比斯清线小品：头戴黑色高礼帽的松石蓝鹅端立画架旁，手持调色盘与羽毛笔审视微缩沙漠风景画',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M56 188 H244" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Easel with miniature desert canvas -->
      <path d="M174 188 L194 94 L214 188 M168 156 H220" stroke="${INK}" stroke-width="1.15" fill="none"/>
      <rect x="172" y="102" width="44" height="36" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <rect x="176" y="106" width="36" height="14" fill="${TURQ}"/>
      <path d="M176 120 L186 113 L196 120 L204 114 L212 120 V134 H176 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.8"/>
      <!-- Top-hatted pale-turquoise goose -->
      <path d="M108 164 V188 M122 164 V188 M102 188 H114 M118 188 H130" stroke="${INK}" stroke-width="1.15"/>
      <path d="M84 150 Q86 128 114 128 Q138 128 142 150 Q138 168 112 168 Q88 168 84 150 Z" fill="${TURQ}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M118 130 Q120 98 114 84 Q112 76 122 76 Q130 76 130 86 Q128 106 130 132" fill="${TURQ}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M130 82 L144 85 L130 89 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <circle cx="123" cy="82" r="1.4" fill="${INK}"/>
      <!-- High silk top hat -->
      <rect x="111" y="54" width="18" height="22" fill="${INK}" stroke="${INK}" stroke-width="1"/>
      <path d="M104 76 H136" stroke="${INK}" stroke-width="1.5"/>
      <rect x="111" y="70" width="18" height="4" fill="${RUST}"/>
      <!-- Palette -->
      <ellipse cx="148" cy="144" rx="13" ry="8.5" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <circle cx="144" cy="142" r="1.8" fill="${RUST}"/>
      <circle cx="151" cy="141" r="1.8" fill="${TURQ}"/>
      <circle cx="153" cy="147" r="1.8" fill="${IVORY}"/>
    `,
  },
  {
    id: 'mb-v-art-02',
    domain: 'art-music',
    alt: '墨比斯清线小品：穿赭黄马甲的长耳兔拉响微缩大提琴，淡松石蓝音符如小云飘浮纸面',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M58 188 H242" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Hare in ochre waistcoat -->
      <path d="M126 84 Q118 52 126 46 Q134 50 134 82 M138 82 Q144 48 152 52 Q152 66 144 86" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="136" cy="94" r="11" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="140" cy="92" r="1.4" fill="${INK}"/>
      <path d="M122 106 H150 L154 152 H118 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M128 152 V188 M144 152 V188" stroke="${INK}" stroke-width="1.2"/>
      <!-- Miniature cello -->
      <path d="M156 106 Q172 108 168 126 Q178 140 166 158 Q152 162 146 146 Q152 132 148 118 Q150 106 156 106 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M159 86 V176 M140 128 L188 118" stroke="${INK}" stroke-width="1.1"/>
      <!-- Floating turquoise note clouds -->
      <path d="M186 78 Q194 68 206 72 Q216 70 218 80 Q218 90 206 90 H188 Q180 88 186 78 Z" fill="${TURQ}" fill-opacity="0.55" stroke="${INK}" stroke-width="0.95"/>
      <circle cx="198" cy="83" r="2.6" fill="${INK}"/>
      <path d="M200.5 83 V72 L209 70 V80" stroke="${INK}" stroke-width="1" fill="none"/>
      <circle cx="206.5" cy="81" r="2.6" fill="${INK}"/>
    `,
  },
  {
    id: 'mb-v-art-03',
    domain: 'art-music',
    alt: '墨比斯清线小品：戴贝雷帽的严肃灰猫守在石座旁，石座上并置古典石膏像与黄铜节拍器',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M56 188 H244" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Plinth with bust & metronome -->
      <rect x="150" y="128" width="54" height="60" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M146 128 H208 M146 188 H208 M158 138 V180 M196 138 V180" stroke="${INK}" stroke-width="0.9"/>
      <path d="M162 128 L166 112 Q170 96 177 96 Q184 96 186 112 L190 128 Z" fill="${TURQ}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M192 128 L198 100 L204 128 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <path d="M198 124 L208 98" stroke="${RUST}" stroke-width="1.1"/>
      <!-- Beret cat -->
      <path d="M98 188 L104 128 Q114 118 124 128 L130 188 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="114" cy="112" r="13" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M104 103 L106 94 L112 100 M124 103 L122 94 L116 100" fill="${STONE}" stroke="${INK}" stroke-width="1"/>
      <path d="M96 100 Q114 88 132 100 Q116 104 96 100 Z" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <circle cx="109" cy="111" r="1.4" fill="${INK}"/>
      <circle cx="119" cy="111" r="1.4" fill="${INK}"/>
      <path d="M98 184 Q80 182 82 162" stroke="${INK}" stroke-width="1.2" fill="none"/>
    `,
  },

  // ── 02 Film (3) ──
  {
    id: 'mb-v-film-01',
    domain: 'film',
    alt: '墨比斯清线小品：戴贝雷帽的白鹤导演透过复古黄铜三脚架摄影机拍摄桌上的纸折微缩城市',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M46 188 H254" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Vintage brass tripod camera -->
      <path d="M148 134 L132 188 M152 134 L152 188 M156 134 L172 188" stroke="${INK}" stroke-width="1.15"/>
      <rect x="136" y="108" width="32" height="24" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="144" cy="99" r="9" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="162" cy="99" r="9" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M168 114 L182 108 V128 L168 122 Z" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <!-- Crane director -->
      <path d="M92 150 V188 M104 150 V188" stroke="${INK}" stroke-width="1.15"/>
      <ellipse cx="98" cy="138" rx="18" ry="13" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M108 130 Q114 102 122 98" stroke="${INK}" stroke-width="5" stroke-linecap="round" fill="none"/>
      <path d="M108 130 Q114 102 122 98" stroke="${IVORY}" stroke-width="2.8" stroke-linecap="round" fill="none"/>
      <path d="M114 96 Q124 88 134 95 Z" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <!-- Miniature paper-fold city -->
      <path d="M196 188 V152 H212 V188 M212 188 V138 H228 V188 M228 188 V160 H242 V188" fill="${TURQ}" fill-opacity="0.45" stroke="${INK}" stroke-width="1"/>
      <path d="M216 146 H224 M216 154 H224 M200 160 H208" stroke="${INK}" stroke-width="0.8"/>
    `,
  },
  {
    id: 'mb-v-film-02',
    domain: 'film',
    alt: '墨比斯清线小品：穿风衣的旅人从展开的电影胶片拱门中走出，上方悬着淡松石蓝弦月',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M52 188 H248" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Film strip archway -->
      <path d="M98 188 V98 Q98 58 150 58 Q202 58 202 98 V188" fill="none" stroke="${INK}" stroke-width="14"/>
      <path d="M98 188 V98 Q98 58 150 58 Q202 58 202 98 V188" fill="none" stroke="${PAPER}" stroke-width="11"/>
      <path d="M98 188 V98 Q98 58 150 58 Q202 58 202 98 V188" fill="none" stroke="${INK}" stroke-width="11" stroke-dasharray="4 6" opacity="0.5"/>
      <path d="M106 188 V100 Q106 68 150 68 Q194 68 194 100 V188 Z" fill="${TURQ}" fill-opacity="0.32" stroke="${INK}" stroke-width="1"/>
      <!-- Crescent moon -->
      <path d="M168 84 A10 10 0 1 1 156 96 A7.5 7.5 0 1 0 168 84 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="0.95"/>
      <!-- Trench-coat silhouette walking out -->
      <path d="M142 188 L146 132 L158 132 L162 188 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="152" cy="122" r="7" fill="${IVORY}" stroke="${INK}" stroke-width="1.05"/>
      <path d="M142 119 H162 L158 113 H146 Z" fill="${INK}"/>
    `,
  },
  {
    id: 'mb-v-film-03',
    domain: 'film',
    alt: '墨比斯清线小品：打领结的礼貌小怪兽手持场记板，站在微缩灯塔瓷碟旁',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M54 188 H246" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Polite kaiju in bow tie -->
      <path d="M98 186 Q94 140 108 112 Q114 96 128 96 Q142 96 144 114 L150 186 Z" fill="${SLATE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M94 126 L88 122 L95 114 M92 144 L86 140 L94 134 M92 162 L86 158 L95 152" fill="${OCHRE}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M120 120 L132 114 L132 126 Z M144 120 L132 114 L132 126 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
      <circle cx="132" cy="105" r="1.8" fill="${IVORY}"/>
      <!-- Clapperboard -->
      <rect x="148" y="128" width="28" height="20" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M148 128 L174 120 L176 126 L150 134 Z" fill="${INK}"/>
      <!-- Miniature lighthouse on saucer -->
      <ellipse cx="212" cy="182" rx="26" ry="5.5" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <path d="M204 180 L208 134 H216 L220 180 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <rect x="206" y="148" width="12" height="8" fill="${RUST}"/>
      <rect x="206" y="164" width="12" height="8" fill="${RUST}"/>
      <path d="M206 134 L212 124 L218 134 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
    `,
  },

  // ── 03 Finance (3) ──
  {
    id: 'mb-v-fin-01',
    domain: 'finance',
    alt: '墨比斯清线小品：戴高礼帽的鹳银行家推着载有巨型黄铜齿轮与红苹果的小货车',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 H252" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Stork banker -->
      <path d="M104 150 V188 M116 150 V188" stroke="${INK}" stroke-width="1.15"/>
      <path d="M94 114 Q112 108 122 124 L118 152 H96 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M110 112 V82" stroke="${INK}" stroke-width="4.5" stroke-linecap="round"/>
      <path d="M110 112 V82" stroke="${IVORY}" stroke-width="2.5" stroke-linecap="round"/>
      <path d="M114 82 L134 86 L114 89 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <rect x="102" y="60" width="15" height="19" fill="${INK}"/>
      <path d="M96 79 H123" stroke="${INK}" stroke-width="1.4"/>
      <!-- Shopping trolley with brass gear & red apple -->
      <path d="M134 124 H146 L154 166 H212 L220 132 H148" fill="none" stroke="${INK}" stroke-width="1.2"/>
      <path d="M164 132 V166 M182 132 V166 M200 132 V166 M152 149 H216" stroke="${INK}" stroke-width="0.75" opacity="0.6"/>
      <circle cx="160" cy="180" r="7" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="204" cy="180" r="7" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="176" cy="144" r="15" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="176" cy="144" r="5.5" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>
      <circle cx="202" cy="154" r="8" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <path d="M202 146 Q206 140 210 142" stroke="${INK}" stroke-width="0.95" fill="none"/>
    `,
  },
  {
    id: 'mb-v-fin-02',
    domain: 'finance',
    alt: '墨比斯清线小品：戴单片眼镜的獾在黄铜天平两端仔细称量厚账本与瓷茶杯',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M52 188 H248" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Balance scale -->
      <path d="M150 78 V186 M126 186 H174 M100 94 L200 84" stroke="${INK}" stroke-width="1.25"/>
      <path d="M100 94 L86 138 H114 Z M200 84 L186 128 H214 Z" fill="none" stroke="${INK}" stroke-width="0.95"/>
      <path d="M84 138 Q100 148 116 138 Z M184 128 Q200 138 216 128 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <!-- Stack of ledgers on left pan -->
      <rect x="88" y="122" width="24" height="6" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
      <rect x="90" y="128" width="22" height="6" fill="${TURQ}" stroke="${INK}" stroke-width="0.9"/>
      <rect x="87" y="134" width="26" height="4" fill="${STONE}" stroke="${INK}" stroke-width="0.9"/>
      <!-- Porcelain teacup on right pan -->
      <path d="M192 114 H208 L205 127 H195 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M208 117 Q214 117 213 122 Q212 125 206 124" fill="none" stroke="${INK}" stroke-width="0.9"/>
      <!-- Monocled badger observer -->
      <path d="M132 186 L138 140 Q150 132 162 140 L168 186 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="150" cy="126" r="11" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M143 118 V132 M157 118 V132" stroke="${INK}" stroke-width="2.6"/>
      <circle cx="156" cy="125" r="4" fill="${TURQ}" fill-opacity="0.45" stroke="${OCHRE}" stroke-width="1.1"/>
    `,
  },
  {
    id: 'mb-v-fin-03',
    domain: 'finance',
    alt: '墨比斯清线小品：穿条纹马甲的鸽子栖在旋转栅门上拨动木算盘，纸页随风飘落',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M50 188 H250" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Turnstile -->
      <rect x="136" y="124" width="24" height="64" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M112 146 H184 M148 134 L178 164" stroke="${INK}" stroke-width="1.3"/>
      <!-- Abacus -->
      <rect x="172" y="100" width="46" height="30" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M172 110 H218 M172 120 H218" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="182" cy="110" r="3" fill="${RUST}" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="192" cy="110" r="3" fill="${RUST}" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="206" cy="120" r="3" fill="${TURQ}" stroke="${INK}" stroke-width="0.8"/>
      <circle cx="196" cy="120" r="3" fill="${TURQ}" stroke="${INK}" stroke-width="0.8"/>
      <!-- Pigeon in waistcoat -->
      <ellipse cx="144" cy="108" rx="18" ry="13" fill="${TURQ}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="154" cy="92" r="8" fill="${TURQ}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M161 91 L170 94 L161 96 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M138 100 V118 M145 100 V119 M152 101 V117" stroke="${INK}" stroke-width="0.7" opacity="0.55"/>
      <!-- Drifting ledger sheets -->
      <path d="M84 82 L104 76 L108 90 L88 96 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M214 68 L232 74 L228 86 L210 80 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },

  // ── 04 Tech (3) ──
  {
    id: 'mb-v-tech-01',
    domain: 'tech',
    alt: '墨比斯清线小品：圆肚皮黄铜发条机器人提着淡松石蓝油壶给花盆里的真空管仙人掌浇油',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M52 188 H248" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Round brass clockwork robot -->
      <circle cx="118" cy="136" r="24" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <rect x="104" y="88" width="28" height="22" rx="4" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="112" cy="99" r="3" fill="${TURQ}" stroke="${INK}" stroke-width="0.9"/>
      <circle cx="124" cy="99" r="3" fill="${TURQ}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M118 88 V76" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="118" cy="74" r="3" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M110 160 V188 M126 160 V188 M102 188 H116 M120 188 H134" stroke="${INK}" stroke-width="1.2"/>
      <!-- Winding key on back -->
      <path d="M94 136 H82 M76 130 A5 5 0 1 0 76 142 A5 5 0 1 0 76 130" fill="none" stroke="${INK}" stroke-width="1.1"/>
      <!-- Turquoise oilcan pouring drop -->
      <path d="M142 132 L168 124 L174 134 L156 142 Z" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <path d="M174 128 L190 120" stroke="${INK}" stroke-width="1.1"/>
      <path d="M193 124 Q196 131 193 134 Q190 131 193 124 Z" fill="${TURQ}" stroke="${INK}" stroke-width="0.8"/>
      <!-- Potted vacuum-tube cactus -->
      <path d="M182 162 H214 L208 188 H188 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M190 162 V132 Q190 120 198 120 Q206 120 206 132 V162 Z" fill="${TURQ}" fill-opacity="0.48" stroke="${INK}" stroke-width="1.1"/>
      <path d="M198 158 V130 M194 138 H202 M194 146 H202" stroke="${INK}" stroke-width="0.9"/>
    `,
  },
  {
    id: 'mb-v-tech-02',
    domain: 'tech',
    alt: '墨比斯清线小品：留八字胡的黄铜卫星悬在沙漠巨石上方，挥动捕蝶网捕捉发光淡松石波纹',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M52 188 H248" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Quiet desert monolith -->
      <path d="M116 188 L124 148 L156 144 L168 188 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <!-- Moustachioed copper satellite -->
      <rect x="116" y="86" width="38" height="26" rx="3" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <rect x="70" y="92" width="42" height="14" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <rect x="158" y="92" width="42" height="14" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <path d="M84 92 V106 M98 92 V106 M172 92 V106 M186 92 V106" stroke="${INK}" stroke-width="0.7"/>
      <!-- Moustache & eyes -->
      <circle cx="129" cy="96" r="1.6" fill="${INK}"/>
      <circle cx="141" cy="96" r="1.6" fill="${INK}"/>
      <path d="M124 104 Q130 100 135 104 Q140 100 146 104" stroke="${INK}" stroke-width="1.4" fill="none"/>
      <!-- Brass butterfly net catching turquoise wavelets -->
      <path d="M154 108 L194 134" stroke="${INK}" stroke-width="1.15"/>
      <ellipse cx="206" cy="142" rx="14" ry="18" transform="rotate(-24 206 142)" fill="${TURQ}" fill-opacity="0.35" stroke="${INK}" stroke-width="1.1"/>
      <path d="M214 128 Q228 134 218 148 M224 132 Q238 140 226 156" fill="none" stroke="${RUST}" stroke-width="1" stroke-dasharray="3 2"/>
    `,
  },
  {
    id: 'mb-v-tech-03',
    domain: 'tech',
    alt: '墨比斯清线小品：戴圆眼镜的腊肠犬在巨型机械打字机前敲字，打字纸向上卷成一座微型阶梯',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M46 188 H254" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Mechanical typewriter -->
      <path d="M138 186 L146 146 H224 L232 186 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <rect x="150" y="134" width="70" height="14" rx="2" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M154 162 H216 M158 170 H212 M162 178 H208" stroke="${IVORY}" stroke-width="1.4" stroke-dasharray="4 4"/>
      <!-- Paper curling into miniature staircase -->
      <path d="M164 134 V90 H176 V80 H188 V70 H200 V60 H212 V134 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M164 100 H212 M176 90 H212 M188 80 H212" stroke="${TURQ}" stroke-width="1"/>
      <!-- Bespectacled dachshund -->
      <ellipse cx="98" cy="164" rx="28" ry="11" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="122" cy="148" r="10" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M130 148 L142 152 L130 154" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <circle cx="124" cy="147" r="3.6" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M80 174 V188 M112 174 V188 M70 162 L60 154" stroke="${INK}" stroke-width="1.2"/>
    `,
  },

  // ── 05 Science (3) ──
  {
    id: 'mb-v-sci-01',
    domain: 'science',
    alt: '墨比斯清线小品：穿赭黄大衣的猫头鹰天文学家站在书堆上，举长黄铜望远镜观测淡松石蓝土星',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M50 188 H250" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Stack of books -->
      <rect x="76" y="176" width="52" height="12" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
      <rect x="82" y="164" width="44" height="12" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <rect x="78" y="152" width="48" height="12" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <!-- Owl astronomer -->
      <path d="M90 152 L94 104 Q104 94 114 104 L118 152 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="104" cy="96" r="12" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="99" cy="95" r="3.2" fill="none" stroke="${INK}" stroke-width="1"/>
      <circle cx="109" cy="95" r="3.2" fill="none" stroke="${INK}" stroke-width="1"/>
      <!-- Brass telescope -->
      <path d="M114 96 L186 72 L189 80 L116 102 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M150 92 L140 188 M152 92 L164 188" stroke="${INK}" stroke-width="1.1"/>
      <!-- Floating turquoise Saturn -->
      <circle cx="222" cy="64" r="14" fill="${TURQ}" stroke="${INK}" stroke-width="1.1"/>
      <ellipse cx="222" cy="64" rx="28" ry="6" transform="rotate(-16 222 64)" fill="none" stroke="${RUST}" stroke-width="1.2"/>
    `,
  },
  {
    id: 'mb-v-sci-02',
    domain: 'science',
    alt: '墨比斯清线小品：安静的赤陶狐狸炼金术士调整水晶棱镜，将日光折射为松石蓝与赭黄光带',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 H252" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Sunlight beam & crystal prism -->
      <path d="M46 72 L144 128" stroke="${OCHRE}" stroke-width="2.4"/>
      <polygon points="156,88 128,160 184,160" fill="${TURQ}" fill-opacity="0.38" stroke="${INK}" stroke-width="1.2"/>
      <path d="M156 88 L156 160" stroke="${IVORY}" stroke-width="0.9" opacity="0.8"/>
      <path d="M168 124 L252 104 L252 118 L172 134 Z" fill="${TURQ}" fill-opacity="0.6" stroke="${INK}" stroke-width="0.8"/>
      <path d="M172 134 L252 122 L252 134 L174 142 Z" fill="${OCHRE}" fill-opacity="0.65" stroke="${INK}" stroke-width="0.8"/>
      <path d="M174 142 L252 138 L252 148 L176 150 Z" fill="${RUST}" fill-opacity="0.65" stroke="${INK}" stroke-width="0.8"/>
      <!-- Alchemist fox -->
      <path d="M84 188 L90 132 L114 132 L120 188 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M92 120 L98 102 L104 114 L112 102 L114 122 L102 132 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M114 142 L134 134" stroke="${INK}" stroke-width="1.2"/>
      <path d="M86 184 Q66 176 74 156" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
    `,
  },
  {
    id: 'mb-v-sci-03',
    domain: 'science',
    alt: '墨比斯清线小品：六轮复古探测车举起小伞挡住单朵口袋雨云，低头观测沙漠菊石化石',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M46 188 H254" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Single pocket raincloud -->
      <path d="M126 64 Q134 50 150 54 Q162 48 170 60 Q176 70 162 72 H130 Q120 72 126 64 Z" fill="${TURQ}" stroke="${INK}" stroke-width="1.05"/>
      <path d="M138 78 V88 M150 78 V90 M162 78 V88" stroke="${SLATE}" stroke-width="1" stroke-dasharray="3 3"/>
      <!-- Umbrella over vintage rover -->
      <path d="M118 112 Q148 90 178 112 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M148 112 V146" stroke="${INK}" stroke-width="1.1"/>
      <!-- Six-wheeled rover -->
      <rect x="110" y="146" width="66" height="24" rx="3" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="122" cy="180" r="8" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="143" cy="180" r="8" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="164" cy="180" r="8" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <!-- Geometric fossil ammonite -->
      <circle cx="212" cy="176" r="12" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M212 176 m0 -8 a8 8 0 1 1 -8 8 a5 5 0 1 1 5 5 a2.5 2.5 0 1 1 -2.5 -2.5" fill="none" stroke="${INK}" stroke-width="1"/>
    `,
  },

  // ── 06 Psychology (3) ──
  {
    id: 'mb-v-psy-01',
    domain: 'psychology',
    alt: '墨比斯清线小品：穿马甲的怀表兔站在沙地同心圆迷宫中央低头看巨型黄铜怀表',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <!-- Concentric sand labyrinth -->
      <ellipse cx="150" cy="180" rx="92" ry="18" fill="${OCHRE}" fill-opacity="0.28" stroke="${INK}" stroke-width="1"/>
      <ellipse cx="150" cy="180" rx="68" ry="12.5" fill="none" stroke="${INK}" stroke-width="0.95" stroke-dasharray="18 6"/>
      <ellipse cx="150" cy="180" rx="44" ry="7.5" fill="none" stroke="${INK}" stroke-width="0.9"/>
      <!-- Waistcoat rabbit -->
      <path d="M138 82 Q132 50 140 46 Q146 54 146 82 M152 82 Q158 48 164 54 Q162 68 156 84" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="148" cy="94" r="11" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M134 106 H162 L166 154 H130 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M140 154 V180 M156 154 V180" stroke="${INK}" stroke-width="1.2"/>
      <!-- Oversized brass pocket watch -->
      <circle cx="182" cy="134" r="14" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="182" cy="134" r="10.5" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M182 134 V126 M182 134 L189 136 M162 124 Q172 118 182 120" stroke="${INK}" stroke-width="1" fill="none"/>
    `,
  },
  {
    id: 'mb-v-psy-02',
    domain: 'psychology',
    alt: '墨比斯清线小品：穿白大褂的猎犬侦探举放大镜观察悬浮思维气泡中的微型国际象棋骑士',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M52 188 H248" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Hound detective in lab coat -->
      <path d="M98 188 L104 120 H134 L140 188 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M118 120 V188" stroke="${INK}" stroke-width="0.85"/>
      <path d="M108 98 Q118 86 130 98 L138 106 L124 114 L108 112 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M108 102 Q100 112 104 122" fill="${STONE}" stroke="${INK}" stroke-width="1"/>
      <path d="M136 134 L162 122" stroke="${INK}" stroke-width="1.2"/>
      <circle cx="172" cy="116" r="12" fill="${TURQ}" fill-opacity="0.45" stroke="${INK}" stroke-width="1.2"/>
      <!-- Floating bubble with chess knight -->
      <circle cx="204" cy="96" r="26" fill="${TURQ}" fill-opacity="0.28" stroke="${INK}" stroke-width="1" stroke-dasharray="3 2"/>
      <path d="M194 112 H214 L212 104 L208 92 Q212 82 200 78 L192 86 L200 90 L196 104 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
    `,
  },
  {
    id: 'mb-v-psy-03',
    domain: 'psychology',
    alt: '墨比斯清线小品：单足独立静思的鹤在喙尖平衡一只融化沙漏与一只纸折千纸鹤',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M56 188 H244" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Standing crane -->
      <path d="M144 148 V188 M144 166 L158 158 L148 172" stroke="${INK}" stroke-width="1.2" fill="none"/>
      <path d="M110 132 Q128 112 156 122 Q168 136 146 148 Q120 152 110 132 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M110 132 Q100 136 94 144 Q112 146 126 142" fill="${INK}"/>
      <path d="M150 124 Q158 92 152 78" stroke="${INK}" stroke-width="5" stroke-linecap="round" fill="none"/>
      <path d="M150 124 Q158 92 152 78" stroke="${IVORY}" stroke-width="2.8" stroke-linecap="round" fill="none"/>
      <path d="M154 78 L184 82 L154 85 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <!-- Sandglass & paper crane balanced on beak -->
      <path d="M174 52 H194 L184 66 L194 80 H174 L184 66 Z" fill="${TURQ}" fill-opacity="0.55" stroke="${INK}" stroke-width="1"/>
      <path d="M204 72 L222 60 L216 78 L234 74 L214 84 Z" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
    `,
  },

  // ── 07 Consciousness (3) ──
  {
    id: 'mb-v-con-01',
    domain: 'consciousness',
    alt: '墨比斯清线小品：披赭黄斗篷的沙漠旅人静坐于落地镜前，镜中映出通向松石蓝星空的敞开拱门',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 H252" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Standing mirror showing open starry turquoise doorway -->
      <rect x="164" y="62" width="52" height="122" rx="26" fill="${TURQ}" stroke="${INK}" stroke-width="1.25"/>
      <rect x="169" y="67" width="42" height="112" rx="21" fill="none" stroke="${INK}" stroke-width="0.9"/>
      <path d="M182 178 V130 Q182 114 190 114 Q198 114 198 130 V178 Z" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>
      <circle cx="182" cy="88" r="2" fill="${IVORY}"/>
      <circle cx="198" cy="96" r="1.8" fill="${IVORY}"/>
      <circle cx="190" cy="80" r="1.5" fill="${OCHRE}"/>
      <path d="M158 188 H222" stroke="${INK}" stroke-width="1.2"/>
      <!-- Seated cloaked traveller -->
      <path d="M84 188 Q88 134 110 124 Q126 130 132 188 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="110" cy="112" r="9.5" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M98 112 Q110 98 122 112" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
    `,
  },
  {
    id: 'mb-v-con-02',
    domain: 'consciousness',
    alt: '墨比斯清线小品：戴圆眼镜的青蛙盘坐于摊开书页上方半空冥想，头顶漂浮柔和松石蓝小云',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M62 188 H238" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Open book below -->
      <path d="M102 184 Q126 172 150 184 Q174 172 198 184 L194 170 Q172 160 150 172 Q128 160 106 170 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M150 172 V184" stroke="${INK}" stroke-width="1"/>
      <!-- Levitating frog in spectacles -->
      <path d="M126 146 Q132 114 150 114 Q168 114 174 146 Q150 154 126 146 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <ellipse cx="150" cy="108" rx="16" ry="11" fill="${TURQ}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="143" cy="104" r="4.2" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <circle cx="157" cy="104" r="4.2" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M147 104 H153" stroke="${INK}" stroke-width="0.9"/>
      <!-- Soft turquoise cloud overhead -->
      <path d="M124 72 Q132 56 150 60 Q164 54 174 68 Q178 78 164 80 H130 Q118 80 124 72 Z" fill="${TURQ}" fill-opacity="0.55" stroke="${INK}" stroke-width="1"/>
    `,
  },
  {
    id: 'mb-v-con-03',
    domain: 'consciousness',
    alt: '墨比斯清线小品：两位静默旅人隔书页拱桥共提一盏发光赭黄提灯',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M46 188 H254" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Page-arch bridge -->
      <path d="M74 188 Q150 128 226 188" fill="none" stroke="${INK}" stroke-width="1.2"/>
      <path d="M88 188 Q150 142 212 188" fill="${TURQ}" fill-opacity="0.32" stroke="${INK}" stroke-width="1"/>
      <!-- Twin figures -->
      <path d="M104 166 L108 122 H122 L126 166 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="115" cy="112" r="7.5" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <path d="M174 166 L178 122 H192 L196 166 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="185" cy="112" r="7.5" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <!-- Shared glowing lantern -->
      <path d="M122 130 Q150 120 178 130" fill="none" stroke="${INK}" stroke-width="1"/>
      <rect x="144" y="124" width="12" height="18" rx="2" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <circle cx="150" cy="133" r="14" fill="${OCHRE}" fill-opacity="0.22"/>
    `,
  },

  // ── 08 Politics (3) ──
  {
    id: 'mb-v-pol-01',
    domain: 'politics',
    alt: '墨比斯清线小品：戴白色法官假发的赤陶红狐狸端坐黄铜天平旁，称量微缩王冠与松石蓝羽毛',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 H252" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Judge fox in curled white wig -->
      <path d="M86 188 L94 120 H126 L134 188 Z" fill="${INK}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M104 120 L110 136 L116 120 Z" fill="${IVORY}"/>
      <path d="M98 116 L102 98 L110 108 L118 98 L122 116 L110 124 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M92 102 Q92 86 110 86 Q128 86 128 102 Q132 116 124 120 H120 Q120 102 110 102 Q100 102 100 120 H96 Q88 116 92 102 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1"/>
      <!-- Brass balance scale -->
      <path d="M192 86 V186 M172 186 H212 M156 102 L228 92" stroke="${INK}" stroke-width="1.2"/>
      <path d="M156 102 L146 138 H166 Z M228 92 L218 128 H238 Z" fill="none" stroke="${INK}" stroke-width="0.9"/>
      <path d="M144 138 Q156 146 168 138 Z M216 128 Q228 136 240 128 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <!-- Tiny crown & heavy feather -->
      <path d="M148 136 L150 124 L156 130 L162 124 L164 136 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M218 122 Q230 112 240 118 Q230 128 218 122 Z" fill="${TURQ}" stroke="${INK}" stroke-width="0.95"/>
    `,
  },
  {
    id: 'mb-v-pol-02',
    domain: 'politics',
    alt: '墨比斯清线小品：严肃的鹈鹕官员举起铁锈红大印章盖向长卷公文，数架纸飞机从卷边滑翔而出',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 H252" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Towering paper scroll -->
      <path d="M146 186 V96 Q146 84 162 84 H210 Q222 84 222 96 V186 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M156 104 H212 M156 116 H204 M156 128 H210 M156 140 H196" stroke="${STONE}" stroke-width="0.9"/>
      <circle cx="192" cy="160" r="10" fill="${RUST}" fill-opacity="0.28" stroke="${RUST}" stroke-width="1.2"/>
      <!-- Pelican bureaucrat -->
      <path d="M84 188 L90 124 H116 L122 188 Z" fill="${STONE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="104" cy="108" r="10" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M112 106 H138 Q132 120 112 114 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.05"/>
      <!-- Giant terracotta stamp -->
      <path d="M122 134 H146 L142 152 H126 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.05"/>
      <!-- Paper planes gliding away -->
      <path d="M196 64 L224 54 L210 74 L206 66 Z" fill="${TURQ}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M226 78 L248 72 L238 86 Z" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },
  {
    id: 'mb-v-pol-03',
    domain: 'politics',
    alt: '墨比斯清线小品：两座古典石棋车在石桌两侧对峙，共同托起一条折叠的松石蓝公共契约缎带',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M50 188 H250" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Classical stone table -->
      <rect x="116" y="144" width="68" height="10" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M128 154 V188 M172 154 V188" stroke="${INK}" stroke-width="1.2"/>
      <!-- Left chess rook -->
      <path d="M82 188 L88 120 H110 L116 188 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M84 120 V106 H92 V112 H96 V106 H102 V112 H106 V106 H114 V120 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <!-- Right chess rook -->
      <path d="M184 188 L190 120 H212 L218 188 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M186 120 V106 H194 V112 H198 V106 H204 V112 H208 V106 H216 V120 Z" fill="${RUST}" stroke="${INK}" stroke-width="1.1"/>
      <!-- Civic treaty ribbon -->
      <path d="M114 134 Q150 116 186 134 Q150 144 114 134 Z" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <circle cx="150" cy="133" r="4.5" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },

  // ── 09 History (3) ──
  {
    id: 'mb-v-his-01',
    domain: 'history',
    alt: '墨比斯清线小品：戴维多利亚双角帽的蜥蜴船长手持黄铜星盘，守在微缩玻璃瓶帆船旁',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 H252" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Lizard captain in bicorne hat -->
      <path d="M88 188 L94 122 H122 L128 188 Z" fill="${SLATE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M98 110 Q108 98 122 108 L128 114 L112 118 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M86 104 Q108 82 130 104 Q108 98 86 104 Z" fill="${INK}"/>
      <circle cx="136" cy="136" r="10" fill="${OCHRE}" stroke="${INK}" stroke-width="1"/>
      <path d="M136 126 V146 M126 136 H146" stroke="${INK}" stroke-width="0.8"/>
      <!-- Ship in glass bottle -->
      <rect x="160" y="138" width="70" height="36" rx="14" fill="${TURQ}" fill-opacity="0.34" stroke="${INK}" stroke-width="1.15"/>
      <rect x="230" y="148" width="14" height="16" fill="${TURQ}" fill-opacity="0.34" stroke="${INK}" stroke-width="1.1"/>
      <rect x="242" y="150" width="6" height="12" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
      <path d="M174 166 H216 L210 172 H180 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.95"/>
      <path d="M188 166 V144 L200 160 H188 M202 166 V148 L212 160 H202" fill="${IVORY}" stroke="${INK}" stroke-width="0.9"/>
    `,
  },
  {
    id: 'mb-v-his-02',
    domain: 'history',
    alt: '墨比斯清线小品：考古陆龟在帆布帐篷旁用软刷拂去泥板铭文上的赭黄沙漠浮沙',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M46 188 H254" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Canvas field tent -->
      <path d="M158 188 L196 102 L238 188 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M196 102 V188 M196 142 L212 188" stroke="${INK}" stroke-width="1"/>
      <path d="M196 142 L182 188 H212 Z" fill="${RUST}" fill-opacity="0.7" stroke="${INK}" stroke-width="0.9"/>
      <!-- Archaeologist tortoise & clay tablet -->
      <path d="M64 168 Q72 134 102 134 Q126 134 132 168 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M72 168 V186 M120 168 V186" stroke="${INK}" stroke-width="1.2"/>
      <circle cx="136" cy="154" r="7" fill="${STONE}" stroke="${INK}" stroke-width="1"/>
      <rect x="142" y="162" width="24" height="26" rx="2" fill="${OCHRE}" stroke="${INK}" stroke-width="1.1"/>
      <path d="M147 170 H161 M147 176 H159 M147 182 H161" stroke="${INK}" stroke-width="0.85"/>
    `,
  },
  {
    id: 'mb-v-his-03',
    domain: 'history',
    alt: '墨比斯清线小品：抱满卷轴的历史学者猫头鹰穿行于古典石拱门与层叠铁锈红平顶山之间',
    body: `
      <rect width="300" height="224" fill="${PAPER}"/>
      <path d="M48 188 H252" stroke="${INK}" stroke-width="1" opacity="0.65"/>
      <!-- Classical arch with distant terracotta mesa -->
      <path d="M104 188 V98 Q104 64 150 64 Q196 64 196 98 V188 H180 V102 Q180 80 150 80 Q120 80 120 102 V188 Z" fill="${IVORY}" stroke="${INK}" stroke-width="1.15"/>
      <path d="M120 140 H180 V102 Q180 80 150 80 Q120 80 120 102 Z" fill="${TURQ}" fill-opacity="0.45"/>
      <path d="M120 140 L134 124 H164 L180 140 Z" fill="${RUST}" stroke="${INK}" stroke-width="0.9"/>
      <!-- Historian owl carrying scrolls -->
      <path d="M138 188 L142 134 H158 L162 188 Z" fill="${OCHRE}" stroke="${INK}" stroke-width="1.15"/>
      <circle cx="150" cy="124" r="10" fill="${IVORY}" stroke="${INK}" stroke-width="1.1"/>
      <rect x="128" y="144" width="44" height="8" rx="3" fill="${TURQ}" stroke="${INK}" stroke-width="1"/>
      <rect x="132" y="152" width="38" height="8" rx="3" fill="${RUST}" stroke="${INK}" stroke-width="1"/>
    `,
  },
];

const VIGNETTE_BY_ID = new Map<string, MoebiusVignette>(VIGNETTES.map((v) => [v.id, v]));

const DOMAIN_VIGNETTES: Record<DomainId, MoebiusVignette[]> = {
  'art-music': [],
  film: [],
  finance: [],
  tech: [],
  science: [],
  psychology: [],
  consciousness: [],
  politics: [],
  history: [],
};

for (const v of VIGNETTES) {
  if (v.domain !== 'bespoke') {
    DOMAIN_VIGNETTES[v.domain].push(v);
  }
}

const BESPOKE_PICK_VIGNETTE_MAP: Record<string, string> = {
  '2026-12-07-09-plato-stanford-edu': 'mb-v-schutz',
  '2026-12-07-02-nautil-us': 'mb-v-mars-water',
};

function fnv1a(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function resolveMoebiusVignette(
  pick: Pick<CuratedPick, 'id' | 'slug' | 'title' | 'domain'>
): MoebiusVignette {
  const bespokeId =
    (pick.id && BESPOKE_PICK_VIGNETTE_MAP[pick.id]) ||
    (pick.slug && BESPOKE_PICK_VIGNETTE_MAP[pick.slug]);
  if (bespokeId) {
    const found = VIGNETTE_BY_ID.get(bespokeId);
    if (found) return found;
  }

  const dom = normalizeDomainId(pick.domain);
  const bucket = DOMAIN_VIGNETTES[dom];
  const seed = (pick.slug || pick.id || pick.title || dom).trim();
  const idx = fnv1a(seed) % bucket.length;
  return bucket[idx];
}

export function getAllMoebiusVignetteIds(): string[] {
  return VIGNETTES.map((v) => v.id);
}

export function renderMoebiusVignetteSprite(symbolIds?: Iterable<string>): string {
  const list: MoebiusVignette[] = [];
  if (symbolIds) {
    const seen = new Set<string>();
    for (const id of symbolIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const found = VIGNETTE_BY_ID.get(id);
      if (found) list.push(found);
    }
  } else {
    list.push(...VIGNETTES);
  }
  if (!list.length) return '';

  const symbols = list
    .map((v) => {
      const clean = v.body
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<rect width="300" height="224" fill="#F6F1E6"\/>/g, '')
        .replace(/\s*\n\s*/g, '')
        .replace(/>\s+</g, '><')
        .replace(/ stroke="#1F1B17"/g, '')
        .replace(/ stroke-width="1(?:\.1[05]?)?"/g, '')
        .trim();
      return `<symbol id="${v.id}" viewBox="0 0 300 224">${clean}</symbol>`;
    })
    .join('');

  return `<svg class="kw-moebius-sprite" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden">${symbols}</svg>`;
}
