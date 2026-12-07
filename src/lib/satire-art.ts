/**
 * Absurdist Satirical Pen-and-Watercolor Illustration Engine (V8.2)
 * Aesthetic: Monty Python × Randall Munroe "What If?" × The New Yorker
 * Palette: Monochrome dip-pen ink (#222220) + Sage watercolor (#5F9B65) + Warm ochre (#C87D4B)
 * Adaptive to light/dark themes via CSS custom properties in global.css.
 * Compact SVG grouping (<g> + merged paths) keeps dist/index.html well below 180 KB.
 */

export interface SatireArtInput {
  id: string;
  title: string;
  domain: string;
  curatorNote?: string;
  excerpt?: string;
  satireScene?: string;
}

function escapeAttr(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fnvHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 20 Hand-Crafted Bespoke Satirical Scenes (grouped by ink/wash layer for ultra-lean SVG bytes):
 * - 8 Today's Edition (NO. 002, 2026-12-06)
 * - 12 Initial Homepage Archive (2026-12-05 top 12)
 */
export const BESPOKE_SATIRE_SCENES: Record<string, string> = {
  // 1. The best money ever spent: earnest figure feeds giant coin to vintage vending machine spitting a star + smug crowned duck
  '2026-12-06-01-worksinprogress-co':
    '<ellipse class="g" cx="136" cy="76" rx="56" ry="44"/><ellipse class="o" cx="68" cy="86" rx="28" ry="20"/>' +
    '<path class="h" d="M26 121Q120 118 214 121"/><path class="d" d="M158 96Q172 86 184 72"/>' +
    '<g class="p"><rect x="104" y="28" width="54" height="90" rx="5"/><rect x="122" y="92" width="28" height="19" rx="2"/>' +
    '<circle cx="56" cy="64" r="9"/><path d="M172 108C172 99 182 95 190 98C194 90 202 88 205 94C207 99 202 108 194 112C184 116 172 114 172 108Z"/></g>' +
    '<rect class="g" x="111" y="36" width="40" height="36" rx="3"/>' +
    '<g class="os"><circle cx="89" cy="76" r="14"/><polygon points="184,48 187,56 196,56 189,61 191,69 184,64 177,69 179,61 172,56 181,56"/><path d="M204 95L214 97L204 100Z"/></g>' +
    '<path class="gs" d="M195 88L198 83L201 87L204 83V89Z"/>' +
    '<path class="k" d="M56 73V101L48 120M56 101L65 120M56 81L74 74M56 84L76 86M184 114L182 120M191 113L194 120"/>' +
    '<g class="t"><rect x="111" y="36" width="40" height="36" rx="3"/><circle cx="89" cy="76" r="10"/>' +
    '<path d="M111 54H151M124 36V72M138 36V72M89 70V82M85 73H93M85 79H93M184 41V45M198 51L202 48M169 50L165 47"/></g>' +
    '<g class="f"><rect x="110" y="79" width="5" height="12" rx="1"/><circle cx="59" cy="63" r="1.3"/><circle cx="199" cy="94" r="1.4"/><path d="M52 75L56 77L60 75L56 73Z"/></g>',

  // 2. Does Behavior Emerge From Beyond the Physical World?: floating top hat & Platonic cloud pulling marionette strings on confused physics student
  '2026-12-06-02-quantamagazine-org':
    '<ellipse class="g" cx="122" cy="40" rx="54" ry="22"/><ellipse class="o" cx="122" cy="102" rx="44" ry="18"/>' +
    '<path class="h" d="M36 122Q120 119 204 122"/><path class="d" d="M102 54L99 88M118 52L120 69M138 51L141 87"/>' +
    '<g class="p"><path d="M84 44C77 44 74 35 81 32C82 23 94 20 101 26C108 18 124 19 129 27C138 23 149 28 148 37C154 40 151 48 143 48H88Z"/>' +
    '<circle cx="120" cy="77" r="9"/><path d="M152 80L168 85L164 102L148 97Z"/></g>' +
    '<path class="os" d="M135 84L152 80L156 97L139 101Z"/>' +
    '<g class="f"><path d="M104 34H136V37H104Z"/><rect x="109" y="16" width="22" height="18" rx="2"/><circle cx="117" cy="76" r="1.2"/><circle cx="123" cy="76" r="1.2"/></g>' +
    '<rect class="gs" x="109" y="29" width="22" height="4"/>' +
    '<path class="k" d="M96 54L144 50M106 48L134 57M120 86V106L111 121M120 106L129 121M120 92L99 88M120 92L141 87"/>' +
    '<g class="t"><path d="M117 81Q120 79 123 81M155 88L162 90M154 93L161 95M133 67Q136 63 139 67M104 68Q101 64 98 68"/>' +
    '<polygon points="60,54 70,48 76,59 64,65"/><polygon points="178,44 188,52 178,62 169,52"/></g>',

  // 3. When I vanished: empty chair with floating trenchcoat, spectacles & steaming coffee; two stick detectives inspecting empty air with magnifiers
  '2026-12-06-03-aeon-co':
    '<ellipse class="o" cx="120" cy="74" rx="46" ry="38"/><ellipse class="g" cx="176" cy="96" rx="28" ry="20"/>' +
    '<path class="h" d="M24 122Q120 119 216 122"/>' +
    '<g class="p"><path d="M106 60L114 54L120 62L126 54L134 60L138 89H102Z"/><circle cx="114" cy="44" r="5"/><circle cx="126" cy="44" r="5"/>' +
    '<circle cx="54" cy="68" r="8"/><circle cx="82" cy="74" r="9"/><circle cx="186" cy="70" r="8"/><circle cx="159" cy="78" r="8"/></g>' +
    '<rect class="os" x="142" y="64" width="12" height="11" rx="2"/>' +
    '<path class="gs" d="M44 64Q54 54 64 64ZM176 66Q186 56 196 66Z"/>' +
    '<path class="k" d="M102 68V120M138 68V120M102 94H138M104 68H136M119 44H121M54 76V102L46 120M54 102L62 120M54 84L74 78M54 88L70 96M74 78L69 83M186 78V103L178 120M186 103L195 120M186 86L166 80M165 81L171 86"/>' +
    '<path class="t" d="M114 54L120 75L126 54M154 67C158 67 158 72 154 72M145 59Q144 54 147 51M150 58Q152 53 149 50"/>',

  // 4. 具透 Plus 后量子密码学 & Android 侧载: welder soldering giant medieval iron padlock onto smartphone while Schrödinger's cat peeks from quantum keyhole
  '2026-12-06-04-sspai-com':
    '<ellipse class="g" cx="146" cy="74" rx="52" ry="42"/><ellipse class="o" cx="84" cy="84" rx="34" ry="24"/>' +
    '<path class="h" d="M24 122Q120 119 216 122"/>' +
    '<g class="d"><ellipse cx="176" cy="68" rx="26" ry="12" transform="rotate(-24 176 68)"/><ellipse cx="176" cy="68" rx="26" ry="12" transform="rotate(24 176 68)"/></g>' +
    '<g class="p"><rect x="98" y="34" width="38" height="72" rx="6"/><circle cx="54" cy="68" r="8"/>' +
    '<path d="M161 78C161 67 167 62 171 64L174 56L179 63H185L190 56L192 65C197 68 197 79 191 84C183 88 167 87 161 78Z"/></g>' +
    '<rect class="g" x="103" y="42" width="28" height="52" rx="2"/>' +
    '<path class="k" d="M126 56V44C126 32 150 32 150 44V56" stroke-width="3.4"/>' +
    '<rect class="os" x="116" y="56" width="44" height="44" rx="6"/>' +
    '<path class="k" d="M54 76V102L46 120M54 102L62 120M54 84L88 76M54 89L82 84"/>' +
    '<path class="t" d="M90 72L97 66M91 77H101M89 81L95 88M84 68L88 61M178 76L180 78L182 76M164 75H170M189 75H195"/>' +
    '<g class="f"><circle cx="117" cy="100" r="2"/><circle cx="138" cy="74" r="5"/><path d="M135 77H141L143 88H133Z"/>' +
    '<rect x="54" y="63" width="10" height="7" rx="1"/><circle cx="175" cy="72" r="1.5"/><circle cx="184" cy="72" r="1.5"/></g>',

  // 5. 科技爱好者周刊第422期 Anthropic 员工看 AI: polite giant robot in tuxedo sipping tea & taking notes while two engineers discuss it
  '2026-12-06-07-ruanyifeng-com':
    '<ellipse class="g" cx="84" cy="74" rx="48" ry="42"/><ellipse class="o" cx="174" cy="84" rx="36" ry="28"/>' +
    '<path class="h" d="M22 122Q120 119 218 122"/>' +
    '<g class="p"><rect x="62" y="28" width="38" height="28" rx="5"/><rect x="56" y="58" width="50" height="44" rx="4"/>' +
    '<rect x="116" y="76" width="15" height="19" rx="2" transform="rotate(-8 123 85)"/><circle cx="158" cy="70" r="8"/><circle cx="192" cy="72" r="8"/>' +
    '<path d="M164 46C164 38 188 38 188 46C188 53 180 54 176 54L172 60V54C167 54 164 51 164 46Z"/></g>' +
    '<g class="f"><circle cx="74" cy="40" r="2.2"/><circle cx="88" cy="40" r="2.2"/><path d="M56 58H72L81 84L90 58H106V102H56Z"/></g>' +
    '<g class="os"><circle cx="81" cy="19" r="3"/><path d="M29 66H44L42 74H31Z"/></g>' +
    '<g class="gs"><path d="M74 62L81 66L88 62V69L81 66L74 69Z"/><rect x="169" y="80" width="12" height="15" rx="1"/></g>' +
    '<path class="k" d="M81 28V20M68 102V120M94 102V120M62 108H100M56 72L38 74V66M106 74L122 80M158 78V104L151 120M158 104L165 120M158 86L173 84M192 80V104L185 120M192 104L199 120M192 88L177 86"/>' +
    '<path class="t" d="M75 48Q81 51 87 48M44 68C47 68 47 72 44 72M34 62Q35 58 37 56M170 46H182M172 50H179"/>',

  // 6. 名教授柯北之老白干: bespectacled professor in academic gown lecturing to clay liquor jugs while a Monty-Python goose takes frantic notes
  '2026-12-06-08-yufree-cn':
    '<ellipse class="o" cx="122" cy="86" rx="54" ry="32"/><ellipse class="g" cx="182" cy="80" rx="30" ry="26"/>' +
    '<path class="h" d="M22 122Q120 119 218 122"/>' +
    '<g class="os"><ellipse cx="104" cy="106" rx="11" ry="13"/><ellipse cx="128" cy="107" rx="10" ry="12"/><ellipse cx="150" cy="108" rx="9" ry="11"/><path d="M174 64L165 67L175 69Z"/></g>' +
    '<g class="p"><circle cx="56" cy="54" r="8"/><path d="M44 63L56 62L68 63L72 104H40Z"/>' +
    '<rect x="99" y="90" width="10" height="5" rx="1"/><rect x="123" y="92" width="10" height="5" rx="1"/><rect x="146" y="94" width="8" height="5" rx="1"/>' +
    '<rect x="100" y="101" width="8" height="9" transform="rotate(45 104 105)"/><rect x="124" y="103" width="7" height="7" transform="rotate(45 128 106)"/>' +
    '<path d="M174 102C174 91 186 88 196 92C204 95 208 104 202 110C194 116 176 113 174 102Z"/>' +
    '<path d="M178 96C174 82 174 68 182 62C186 59 192 61 192 66C192 71 185 73 185 80V94Z"/>' +
    '<rect x="158" y="84" width="14" height="10" transform="rotate(-12 165 89)"/></g>' +
    '<path class="gs" d="M66 76H84L82 120H68Z"/>' +
    '<g class="f"><polygon points="42,42 56,36 70,42 56,48"/><circle cx="182" cy="64" r="1"/></g>' +
    '<path class="k" d="M64 72L82 62M48 104V120M64 104V120M185 113L182 121M193 113L196 121"/>' +
    '<g class="t"><circle cx="54" cy="54" r="2.6"/><circle cx="60" cy="54" r="2.6"/><circle cx="182" cy="64" r="2.8"/><path d="M68 43V52M167 86L173 74"/></g>',

  // 7. 让人头晕的真相 伊丽莎白·霍姆斯: black-turtleneck presenter unveiling glowing cardboard box containing one deadpan screaming rubber chicken
  '2026-12-06-06-cinephilia-net':
    '<ellipse class="o" cx="144" cy="74" rx="48" ry="40"/><ellipse class="g" cx="68" cy="86" rx="28" ry="24"/>' +
    '<path class="h" d="M22 122Q120 119 218 122"/>' +
    '<path class="gs" d="M104 56Q94 76 86 106Q100 100 108 106L114 70Z"/>' +
    '<path class="os" d="M136 72C136 58 140 46 144 46C148 46 151 56 150 72Z"/>' +
    '<g class="p"><circle cx="62" cy="54" r="9"/><rect x="116" y="72" width="54" height="48" rx="2"/>' +
    '<circle cx="141" cy="53" r="3"/><circle cx="147" cy="53" r="3"/><path d="M142 58L144 65L148 58Z"/><rect x="188" y="92" width="20" height="14" rx="2"/></g>' +
    '<g class="f"><path d="M52 63H72L75 96H49Z"/><circle cx="141" cy="53" r="1.2"/><circle cx="147" cy="53" r="1.2"/>' +
    '<path d="M141 46L143 41L146 45L149 41L148 46Z"/><polygon points="188,96 180,92 180,106 188,102"/></g>' +
    '<path class="k" d="M56 96V120M68 96V120M72 70L104 56M52 72L42 86M116 72L106 60H126L116 72ZM170 72L180 60H160L170 72ZM198 106L192 121M198 106L205 121"/>' +
    '<path class="t" d="M53 52C52 43 72 43 71 52M58 55H66M126 30L130 42M143 24V38M160 30L156 42M174 42L166 50"/>',

  // 8. One Regulation E, Two Very Different Regimes: classical justice scale heaped with binders vs one tiny glittering bank card; wigged pigeon banging gavel
  '2026-12-06-05-bitsaboutmoney-com':
    '<ellipse class="g" cx="120" cy="76" rx="58" ry="40"/><ellipse class="o" cx="176" cy="84" rx="28" ry="22"/>' +
    '<path class="h" d="M24 122Q120 119 216 122"/>' +
    '<g class="p"><path d="M36 86Q54 96 72 86ZM168 100Q186 110 204 100Z"/><rect x="40" y="75" width="28" height="10" rx="1"/><rect x="44" y="55" width="22" height="10" rx="1"/>' +
    '<ellipse cx="122" cy="40" rx="13" ry="9"/><circle cx="111" cy="31" r="6"/><path d="M108 24C112 20 120 22 119 29C122 31 120 36 116 35"/></g>' +
    '<rect class="gs" x="42" y="65" width="24" height="10" rx="1"/>' +
    '<g class="os"><rect x="46" y="45" width="18" height="10" rx="1"/><rect x="174" y="86" width="24" height="14" rx="2"/><path d="M105 31L100 33L105 35Z"/>' +
    '<rect x="139" y="23" width="11" height="6" rx="1" transform="rotate(35 144 26)"/></g>' +
    '<g class="f"><rect x="174" y="90" width="24" height="3"/><circle cx="110" cy="30" r="1.2"/></g>' +
    '<path class="k" d="M120 52V118M100 118H140M54 58L186 72M132 39L144 30"/>' +
    '<path class="t" d="M54 58L42 86M54 58L66 86M186 72L174 100M186 72L198 100M202 80L207 76M204 88H210M169 82L165 78"/>',

  // 9. Bickering Buildings (Athens 1854): angry Byzantine dome church & Neoclassical temple shouting at each other over tiny bewildered pedestrian
  '2026-12-05-01-publicdomainreview-org':
    '<ellipse class="o" cx="68" cy="78" rx="38" ry="34"/><ellipse class="g" cx="172" cy="78" rx="38" ry="34"/>' +
    '<path class="h" d="M20 122Q120 119 220 122"/>' +
    '<g class="p"><rect x="38" y="64" width="52" height="54" rx="2"/><rect x="148" y="62" width="56" height="56"/><circle cx="119" cy="98" r="5"/></g>' +
    '<path class="os" d="M44 64C44 40 84 40 84 64Z"/><polygon class="gs" points="142,62 176,40 210,62"/>' +
    '<g class="f"><circle cx="57" cy="83" r="2"/><circle cx="71" cy="83" r="2"/><circle cx="166" cy="82" r="2"/><circle cx="186" cy="82" r="2"/><ellipse cx="176" cy="95" rx="6" ry="4"/></g>' +
    '<path class="k" d="M64 38V46M60 41H68M52 75L61 79M76 75L67 79M57 96Q64 90 71 96M90 84L103 78M161 77L170 73M191 77L182 73M148 84L135 78M119 103V114L114 121M119 114L124 121M119 107L111 104M119 107L127 104"/>' +
    '<path class="t" d="M156 64V116M169 64V116M183 64V116M196 64V116M104 62L112 68L108 72L116 76M134 62L126 68L130 72L122 76"/>',

  // 10. How the world wiped out smallpox for under $2B: giant bifurcated needle pinning crowned virus inside dotted ring-fence on globe + piggy bank
  '2026-12-05-32-worksinprogress-news':
    '<ellipse class="g" cx="116" cy="76" rx="54" ry="42"/><ellipse class="o" cx="184" cy="96" rx="24" ry="18"/>' +
    '<path class="h" d="M24 122Q120 119 216 122"/>' +
    '<g class="p"><circle cx="106" cy="82" r="36"/><ellipse cx="182" cy="100" rx="18" ry="13"/></g>' +
    '<g class="d"><circle cx="112" cy="74" r="19"/><path d="M182 80V87"/></g>' +
    '<g class="os"><circle cx="112" cy="74" r="9"/><circle cx="199" cy="99" r="4"/><circle cx="182" cy="74" r="6"/></g>' +
    '<ellipse class="gs" cx="44" cy="26" rx="6" ry="3" transform="rotate(34 44 26)"/>' +
    '<g class="f"><circle cx="109" cy="73" r="1.2"/><circle cx="115" cy="73" r="1.2"/><circle cx="192" cy="96" r="1.5"/></g>' +
    '<path class="k" d="M46 28L102 66L109 62M102 66L105 73M172 112V120M190 112V120M164 98Q158 95 161 92"/>' +
    '<path class="t" d="M74 74Q106 66 138 76M76 92Q106 100 136 90M106 46V118M112 61V65M112 83V87M99 74H103M121 74H125M103 65L106 68M118 80L121 83"/>',

  // 11. Why Did Big Pharma Abandon Antibiotics?: wonder pill locked in padlocked museum display while tycoon pushes candy cart past grinning germ
  '2026-12-05-31-construction-physics-com':
    '<ellipse class="g" cx="70" cy="76" rx="40" ry="38"/><ellipse class="o" cx="168" cy="84" rx="42" ry="30"/>' +
    '<path class="h" d="M20 122Q120 119 220 122"/>' +
    '<g class="p"><rect x="34" y="42" width="54" height="56" rx="3"/><circle cx="128" cy="64" r="8"/><path d="M150 76H192L186 104H156Z"/><circle cx="160" cy="112" r="5"/><circle cx="182" cy="112" r="5"/></g>' +
    '<g class="gs"><rect x="30" y="98" width="62" height="22" rx="2"/><circle cx="174" cy="70" r="7"/><ellipse cx="206" cy="96" rx="9" ry="6"/></g>' +
    '<g class="os"><rect x="49" y="64" width="24" height="12" rx="6" transform="rotate(-24 61 70)"/><circle cx="162" cy="72" r="6"/><circle cx="185" cy="73" r="5"/></g>' +
    '<g class="f"><rect x="55" y="92" width="12" height="10" rx="1.5"/><rect x="120" y="46" width="16" height="11" rx="1"/><circle cx="204" cy="95" r="1.2"/><circle cx="209" cy="95" r="1.2"/></g>' +
    '<path class="k" d="M58 92V88C58 85 64 85 64 88V92M116 57H140M128 72V101L120 120M128 101L136 120M128 82L152 84"/>' +
    '<path class="t" d="M56 54V58M68 52L72 56M46 60L50 63M203 98Q206 101 210 98M206 90V86M214 94L218 92"/>',

  // 12. With a Counterexample, Mathematicians Show It's an Unfair World: 95% cake wedge for smug cat vs microscopic crumb under magnifier
  '2026-12-05-33-quantamagazine-org':
    '<ellipse class="o" cx="92" cy="82" rx="50" ry="34"/><ellipse class="g" cx="178" cy="76" rx="34" ry="28"/>' +
    '<path class="h" d="M20 122Q120 119 220 122"/>' +
    '<g class="os"><path d="M40 94L96 66L128 84V104L72 118L40 104Z"/><circle cx="152" cy="110" r="2.2"/></g>' +
    '<g class="p"><path d="M40 94L96 66L128 84L72 102Z"/><path d="M70 76C70 64 80 60 88 64L91 55L95 63H100L104 55L105 66C109 70 107 80 98 83H75Z"/>' +
    '<ellipse cx="152" cy="112" rx="14" ry="4"/><circle cx="176" cy="64" r="8"/><circle cx="152" cy="98" r="8"/><circle cx="204" cy="68" r="7.5"/></g>' +
    '<path class="gs" d="M188 52A14 14 0 0 1 216 52Z"/>' +
    '<path class="k" d="M176 72V101L168 120M176 101L184 120M176 82L156 96M204 76V102L197 120M204 102L211 120M204 84L192 78"/>' +
    '<path class="t" d="M72 102V118M84 71H88M96 71H100M90 75Q92 77 94 75"/>',

  // 13. Collections: The Fate of Classics: classical bust in lab goggles inside glass comparative-lab bell jar; polisher vs scientist
  '2026-12-05-71-acoup-blog':
    '<ellipse class="g" cx="120" cy="76" rx="54" ry="42"/><ellipse class="o" cx="120" cy="108" rx="44" ry="14"/>' +
    '<path class="h" d="M22 122Q120 119 218 122"/>' +
    '<g class="os"><rect x="88" y="98" width="64" height="22" rx="2"/><ellipse cx="81" cy="71" rx="7" ry="5"/><rect x="209" y="98" width="6" height="18" rx="3"/></g>' +
    '<g class="p"><path d="M92 98V52C92 34 148 34 148 52V98Z" fill-opacity=".45"/><path d="M106 96C106 84 114 82 120 82C126 82 134 84 134 96Z"/>' +
    '<ellipse cx="120" cy="64" rx="12" ry="15"/><circle cx="52" cy="70" r="8"/><circle cx="186" cy="70" r="8"/><rect x="158" y="78" width="11" height="15" rx="1"/></g>' +
    '<g class="gs"><rect x="109" y="59" width="10" height="7" rx="3"/><rect x="121" y="59" width="10" height="7" rx="3"/><rect x="200" y="92" width="6" height="24" rx="3"/></g>' +
    '<path class="k" d="M119 62H121M52 78V102L45 120M52 102L59 120M52 86L76 74M186 78V102L179 120M186 102L193 120M186 86L168 84"/>' +
    '<path class="t" d="M109 56Q114 48 120 50Q126 48 131 56"/>',

  // 14. We need more goat sacrifices: corporate boardroom with pie-chart easel & bewildered garlanded goat placed solemnly on conference table
  '2026-12-05-41-experimental-history-com':
    '<ellipse class="g" cx="122" cy="78" rx="58" ry="38"/><ellipse class="o" cx="122" cy="64" rx="28" ry="20"/>' +
    '<path class="h" d="M22 122Q120 119 218 122"/>' +
    '<g class="p"><rect x="28" y="34" width="38" height="34" rx="2"/><rect x="70" y="88" width="102" height="9" rx="2"/>' +
    '<ellipse cx="122" cy="68" rx="20" ry="12"/><circle cx="102" cy="60" r="7.5"/><circle cx="62" cy="72" r="7"/><circle cx="184" cy="72" r="7"/></g>' +
    '<circle class="g" cx="47" cy="51" r="11"/><path class="gs" d="M107 62Q114 70 118 60"/>' +
    '<g class="os"><circle cx="112" cy="66" r="2.5"/><circle cx="117" cy="63" r="2.5"/></g>' +
    '<circle class="f" cx="100" cy="59" r="1.4"/>' +
    '<path class="k" d="M38 68L32 94M56 68L62 94M84 97V120M158 97V120M98 54L94 46M104 53L106 46M109 79V88M116 80V88M130 80V88M136 79V88M62 79V104L56 120M62 104L68 120M62 86L78 82M184 79V104L178 120M184 104L190 120M184 86L168 82"/>' +
    '<path class="t" d="M47 51V40M47 51L57 55M98 67L95 72M122 40V46M136 44L140 40M108 42L104 38"/>',

  // 15. Why we can’t have nice things (Procedure Fetish): tiny bridge over puddle crushed by towering forms, red tape & giant rubber stamp
  '2026-12-05-62-niskanencenter-org':
    '<ellipse class="o" cx="116" cy="84" rx="58" ry="34"/><ellipse class="g" cx="176" cy="66" rx="28" ry="26"/>' +
    '<path class="h" d="M22 122Q120 119 218 122"/><ellipse class="g" cx="98" cy="116" rx="34" ry="6"/>' +
    '<g class="p"><rect x="78" y="88" width="44" height="12" rx="1"/><rect x="82" y="76" width="42" height="12" rx="1" transform="rotate(-3 103 82)"/>' +
    '<rect x="84" y="52" width="40" height="12" rx="1" transform="rotate(-4 104 58)"/><rect x="80" y="40" width="42" height="12" rx="1" transform="rotate(3 101 46)"/>' +
    '<circle cx="44" cy="78" r="7.5"/><circle cx="174" cy="70" r="8"/></g>' +
    '<g class="os"><rect x="76" y="64" width="46" height="12" rx="1" transform="rotate(2 99 70)"/><rect x="136" y="68" width="24" height="8" rx="1"/><circle cx="148" cy="54" r="5"/></g>' +
    '<path class="gs" d="M36 74Q44 66 52 74Z"/><path class="d" d="M68 96Q136 82 72 64Q138 52 80 34"/>' +
    '<path class="k" d="M68 114Q98 100 128 114M82 108V116M114 108V116M44 86V106L38 120M44 106L50 120M44 92L58 96M58 84V116M174 78V103L167 120M174 103L181 120M174 86L154 74M148 68V56"/>',

  // 16. Finding a Friend’s House (Kiarostami): steep zigzag hillside path to lone olive tree, kid with giant notebook, 35mm movie camera below
  '2026-12-05-11-brightwalldarkroom-com':
    '<ellipse class="o" cx="118" cy="86" rx="68" ry="38"/><ellipse class="g" cx="146" cy="40" rx="34" ry="22"/>' +
    '<g class="p"><path d="M24 122Q76 46 146 46Q188 46 218 122Z"/><circle cx="118" cy="68" r="5.5"/><path d="M135 62L144 65L142 77L133 74Z"/><rect x="174" y="88" width="24" height="15" rx="2"/></g>' +
    '<g class="gs"><circle cx="144" cy="27" r="11"/><circle cx="135" cy="31" r="7"/><circle cx="153" cy="31" r="7"/><circle cx="180" cy="82" r="6"/><circle cx="192" cy="82" r="6"/></g>' +
    '<path class="os" d="M124 65L135 62L137 74L126 77Z"/><polygon class="f" points="174,92 165,88 165,102 174,98"/>' +
    '<path class="k" d="M144 46V32M48 120L166 106L74 92L156 78L94 64L144 48M118 73V83L114 90M118 83L123 89M118 77L127 74M186 103L178 121M186 103L194 121"/>',

  // 17. Network (50th Anniversary): vintage 1970s CRT TV sprouting giant megaphone shouting lightning at yelling apartment windows + ratings arrow
  '2026-12-05-12-cinephiliabeyond-org':
    '<ellipse class="o" cx="96" cy="76" rx="52" ry="40"/><ellipse class="g" cx="180" cy="74" rx="34" ry="32"/>' +
    '<path class="h" d="M20 122Q120 119 220 122"/>' +
    '<g class="p"><rect x="34" y="54" width="66" height="54" rx="6"/><rect x="168" y="42" width="42" height="78" rx="2"/>' +
    '<rect x="175" y="52" width="12" height="14"/><rect x="192" y="52" width="12" height="14"/><rect x="175" y="76" width="12" height="14"/><rect x="192" y="76" width="12" height="14"/></g>' +
    '<rect class="g" x="42" y="62" width="42" height="36" rx="4"/><rect class="t" x="42" y="62" width="42" height="36" rx="4"/>' +
    '<g class="os"><polygon points="86,74 134,54 134,100 86,84"/><polygon points="122,25 112,28 119,36"/></g>' +
    '<g class="f"><circle cx="92" cy="68" r="2.5"/><circle cx="92" cy="77" r="2.5"/><ellipse cx="63" cy="81" rx="8" ry="6"/>' +
    '<circle cx="181" cy="59" r="2.2"/><circle cx="198" cy="59" r="2.2"/><circle cx="181" cy="83" r="2.2"/><circle cx="198" cy="83" r="2.2"/></g>' +
    '<path class="k" d="M46 108L40 120M88 108L94 120M56 54L46 38M76 54L86 38M140 66L152 60L148 70L160 64M140 84L154 88L148 94L162 96M46 92L66 72L78 78L118 30"/>',

  // 18. In Search of the Universal Language: 17th-century bishop on ladder cramming whale, teacup & cloud into taxonomy cabinet + vector cube
  '2026-12-05-34-asteriskmag-com':
    '<ellipse class="g" cx="132" cy="76" rx="56" ry="42"/><ellipse class="o" cx="64" cy="74" rx="28" ry="30"/>' +
    '<path class="h" d="M20 122Q120 119 220 122"/>' +
    '<g class="p"><rect x="108" y="28" width="76" height="86" rx="2"/><path d="M164 46C162 42 167 38 171 40C174 37 180 40 179 46Z"/>' +
    '<circle cx="76" cy="48" r="7"/><polygon points="196,86 208,80 216,88 204,94"/></g>' +
    '<g class="gs"><path d="M112 46C114 36 126 36 130 44L133 38V48H112Z"/><circle cx="146" cy="70" r="7"/></g>' +
    '<g class="os"><path d="M140 42H152L150 50H142ZM69 42L76 26L83 42Z"/><polygon points="121,64 130,69 121,76 112,69"/></g>' +
    '<g class="f"><circle cx="196" cy="104" r="1.8"/><circle cx="206" cy="108" r="1.8"/><circle cx="214" cy="101" r="1.8"/></g>' +
    '<path class="k" d="M58 120L76 48M74 120L92 48M62 104H78M66 88H82M70 72H86M74 56H90M76 55V74M76 62L104 52M165 98L178 92M165 104H178"/>' +
    '<path class="t" d="M108 56H184M108 84H184M134 28V114M159 28V114M152 44C155 44 155 48 152 48M146 63V77M139 70H153"/>',

  // 19. How Snow Insects Survive Freezing Temps: shivering thermometer & scarfed snow-insect strolling on 5 legs waving bye to frozen 6th leg
  '2026-12-05-38-quantamagazine-org':
    '<ellipse class="g" cx="118" cy="76" rx="64" ry="40"/><ellipse class="o" cx="170" cy="68" rx="28" ry="22"/>' +
    '<path class="d" d="M150 86Q166 78 178 84"/>' +
    '<g class="p"><path d="M20 122Q78 92 142 104Q184 112 220 98V122Z"/><rect x="42" y="34" width="12" height="58" rx="6"/>' +
    '<ellipse cx="116" cy="76" rx="18" ry="10"/><circle cx="136" cy="73" r="7"/></g>' +
    '<g class="gs"><circle cx="48" cy="96" r="10"/><rect x="46" y="74" width="4" height="18"/></g>' +
    '<path class="os" d="M126 70H134V78H126ZM128 77L116 86L121 89L132 79Z"/>' +
    '<circle class="f" cx="138" cy="72" r="1.4"/>' +
    '<path class="k" d="M140 67L148 58M136 66L142 56M104 84L98 100M111 86L108 102M118 86L120 102M126 84L132 101M131 82L144 88M178 106L186 84L194 80"/>' +
    '<path class="t" d="M36 44Q32 48 36 52M60 44Q64 48 60 52M54 46H59M54 56H59M54 66H59M135 76Q138 78 141 76M84 36V44M80 40H88M166 36V44M162 40H170M198 52V60M194 56H202"/>',

  // 20. Private School Voucher & Expulsion (ProPublica): iron gate propped by voucher bill; headmaster pulling trapdoor lever under questioning parent & kid
  '2026-12-05-64-propublica-org':
    '<ellipse class="o" cx="84" cy="76" rx="46" ry="38"/><ellipse class="g" cx="176" cy="80" rx="36" ry="30"/>' +
    '<path class="h" d="M20 122Q120 119 220 122"/>' +
    '<rect class="gs" x="30" y="96" width="38" height="20" rx="2" transform="rotate(-10 49 106)"/>' +
    '<g class="os"><circle cx="134" cy="86" r="4"/><ellipse cx="158" cy="46" rx="10" ry="12"/></g>' +
    '<g class="p"><circle cx="49" cy="106" r="5"/><circle cx="116" cy="60" r="8"/><rect x="94" y="68" width="9" height="12"/>' +
    '<circle cx="172" cy="74" r="7.5"/><circle cx="192" cy="88" r="5.5"/></g>' +
    '<g class="f"><path d="M108 55H124L121 48H111Z"/><circle cx="158" cy="51" r="1.2"/></g>' +
    '<path class="k" d="M34 118V48Q64 30 94 48V118M116 68V100L110 118M116 100L123 118M116 78L134 86L142 118M116 78L102 74M150 118L206 112M172 82V104L167 116M172 104L177 115M172 88L162 66M192 94V106L188 114M192 106L196 113M192 98L182 94"/>' +
    '<path class="t" d="M46 44V118M58 39V118M70 39V118M82 44V118M34 74H94M158 58L162 66M156 43C156 40 161 40 161 43C161 45 158 46 158 48"/>',
};

// ============================================================================
// Modular Satirical Combinator (12 Actors × 12 Absurd Props × 8 Twists = 1,152)
// Used for the remaining 68 archive picks & all future Worker-curated picks
// ============================================================================

export const SATIRE_ACTORS = [
  'philosopher',
  'scientist',
  'detective',
  'robot',
  'goose',
  'cat',
  'bureaucrat',
  'director',
  'musician',
  'historian',
  'banker',
  'kid',
] as const;

export const SATIRE_PROPS = [
  'scales',
  'vending',
  'labyrinth',
  'megaphone',
  'telescope',
  'hourglass',
  'cage',
  'pedestal',
  'typewriter',
  'blueprint',
  'mirror',
  'boat',
] as const;

export const SATIRE_TWISTS = [
  'clouds',
  'lightning',
  'spotlight',
  'orbit',
  'stairs',
  'curtain',
  'rain',
  'stars',
] as const;

export type SatireActor = (typeof SATIRE_ACTORS)[number];
export type SatireProp = (typeof SATIRE_PROPS)[number];
export type SatireTwist = (typeof SATIRE_TWISTS)[number];

const ACTOR_SHAPES: Record<SatireActor, string> = {
  philosopher:
    '<g class="p"><circle cx="62" cy="60" r="9"/><path d="M48 70L62 68L76 70L80 112H44Z"/></g><path class="t" d="M56 67Q62 76 68 67"/><path class="k" d="M72 78L94 70M54 112V120M70 112V120"/>',
  scientist:
    '<g class="p"><circle cx="62" cy="62" r="8.5"/><path d="M52 71H72L75 104H49Z"/></g><g class="gs"><rect x="55" y="59" width="7" height="5" rx="2"/><rect x="63" y="59" width="7" height="5" rx="2"/></g><path class="k" d="M56 104V120M68 104V120M72 80L94 74M52 82L42 94"/>',
  detective:
    '<g class="p"><circle cx="60" cy="64" r="8"/><circle cx="92" cy="71" r="8"/></g><path class="gs" d="M50 60Q60 50 70 60Z"/><path class="k" d="M60 72V101L52 120M60 101L68 120M60 82L84 74"/>',
  robot:
    '<g class="p"><rect x="48" y="42" width="28" height="22" rx="4"/><rect x="44" y="66" width="36" height="36" rx="4"/></g><circle class="os" cx="62" cy="33" r="3"/><g class="f"><circle cx="56" cy="52" r="2"/><circle cx="68" cy="52" r="2"/></g><path class="k" d="M62 42V34M54 102V120M70 102V120M80 78L98 74"/>',
  goose:
    '<g class="p"><path d="M44 102C44 90 58 86 70 90C78 93 82 103 74 110C64 116 46 113 44 102Z"/><path d="M66 92C70 76 70 60 60 56C54 54 50 58 53 63C56 67 60 70 59 86Z"/></g><path class="os" d="M66 58L78 60L66 63Z"/><circle class="f" cx="60" cy="58" r="1.5"/><path class="k" d="M56 113L53 121M65 113L68 121"/>',
  cat:
    '<g class="p"><path d="M46 106C46 86 56 76 66 76C76 76 82 88 82 106ZM52 72L54 58L61 66H69L76 58L78 72C80 78 76 84 65 84C54 84 50 78 52 72Z"/></g><g class="f"><circle cx="60" cy="73" r="1.5"/><circle cx="70" cy="73" r="1.5"/></g><path class="k" d="M46 104Q34 94 38 80M56 106V120M72 106V120"/>',
  bureaucrat:
    '<circle class="p" cx="60" cy="62" r="8"/><path class="f" d="M50 56H70C70 47 50 47 50 56Z"/><rect class="os" x="82" y="70" width="14" height="10" rx="1"/><path class="k" d="M60 70V100L52 120M60 100L68 120M60 80L86 76"/>',
  director:
    '<g class="p"><circle cx="60" cy="64" r="8"/><rect x="80" y="66" width="18" height="14" rx="1"/></g><path class="os" d="M49 59Q58 48 72 56Q64 62 49 59Z"/><path class="f" d="M80 66H98V70H80Z"/><path class="k" d="M60 72V101L52 120M60 101L68 120M60 82L84 74"/>',
  musician:
    '<circle class="p" cx="60" cy="62" r="8"/><path class="f" d="M55 72L60 75L65 72V77L60 75L55 77Z"/><path class="k" d="M60 70V101L52 120M60 101L68 120M60 80L86 64M60 84L44 74"/><path class="t" d="M86 64L100 54"/>',
  historian:
    '<g class="p"><circle cx="60" cy="62" r="8"/><rect x="78" y="68" width="16" height="22" rx="3"/></g><path class="os" d="M48 58Q60 48 72 58Z"/><path class="k" d="M60 70V101L52 120M60 101L68 120M60 82L82 78"/><path class="t" d="M82 74H90M82 80H90"/>',
  banker:
    '<circle class="p" cx="60" cy="64" r="8"/><rect class="f" x="52" y="46" width="16" height="11"/><circle class="os" cx="92" cy="78" r="8"/><circle class="t" cx="63" cy="64" r="2.8"/><path class="k" d="M48 57H72M60 72V101L52 120M60 101L68 120M60 82L86 78"/>',
  kid:
    '<circle class="p" cx="62" cy="74" r="7.5"/><path class="gs" d="M55 68H68L74 71H55Z"/><path class="k" d="M62 82V104L55 120M62 104L69 120M62 90L84 82M62 92L48 84"/>',
};

const PROP_SHAPES: Record<SatireProp, string> = {
  scales:
    '<path class="k" d="M164 56V118M146 118H182M128 62L198 74"/><path class="t" d="M128 62L120 84M128 62L136 84M198 74L190 96M198 74L206 96"/><path class="os" d="M116 84Q128 92 140 84Z"/><path class="gs" d="M186 96Q198 104 210 96Z"/>',
  vending:
    '<rect class="p" x="136" y="42" width="52" height="76" rx="4"/><rect class="g" x="143" y="50" width="38" height="32" rx="2"/><path class="t" d="M143 66H181M162 50V82"/><rect class="os" x="148" y="94" width="28" height="14" rx="2"/>',
  labyrinth:
    '<rect class="p" x="130" y="46" width="66" height="66" rx="3"/><path class="k" d="M142 46V94H182V60H154V82H170"/><circle class="os" cx="163" cy="74" r="4"/>',
  megaphone:
    '<polygon class="os" points="126,76 186,48 186,104 126,86"/><path class="k" d="M138 86L134 106M194 64L206 58M194 78H208M194 92L206 98"/>',
  telescope:
    '<path class="k" d="M164 82L148 120M164 82L180 120"/><polygon class="gs" points="122,74 196,52 200,66 124,82"/><circle class="os" cx="206" cy="48" r="6"/>',
  hourglass:
    '<path class="k" d="M140 44H188M140 118H188"/><path class="p" d="M146 44L164 81L146 118H182L164 81L182 44Z"/><polygon class="os" points="152,116 176,116 164,96"/><polygon class="gs" points="154,50 174,50 164,66"/>',
  cage:
    '<path class="k" d="M164 34V44"/><path class="p" d="M138 112V64C138 44 190 44 190 64V112Z"/><path class="t" d="M150 48V112M164 44V112M178 48V112M138 82H190"/><circle class="os" cx="164" cy="72" r="9"/>',
  pedestal:
    '<rect class="p" x="142" y="76" width="44" height="42" rx="2"/><rect class="gs" x="136" y="70" width="56" height="8" rx="1"/><ellipse class="os" cx="164" cy="58" rx="13" ry="10"/><circle class="f" cx="168" cy="56" r="1.5"/>',
  typewriter:
    '<rect class="p" x="142" y="42" width="40" height="34" rx="2"/><path class="t" d="M149 52H175M149 60H170M149 68H176"/><path class="gs" d="M132 76H192L198 112H126Z"/><g class="p"><circle cx="144" cy="96" r="3"/><circle cx="156" cy="96" r="3"/><circle cx="168" cy="96" r="3"/><circle cx="180" cy="96" r="3"/></g>',
  blueprint:
    '<rect class="p" x="128" y="46" width="68" height="58" rx="3"/><circle class="os" cx="152" cy="74" r="13"/><circle class="gs" cx="176" cy="82" r="9"/><g class="p"><circle cx="152" cy="74" r="4"/><circle cx="176" cy="82" r="3"/></g><path class="k" d="M144 104V120M180 104V120"/>',
  mirror:
    '<ellipse class="p" cx="164" cy="74" rx="24" ry="34"/><ellipse class="g" cx="164" cy="74" rx="18" ry="27"/><path class="k" d="M164 108V120M148 120H180"/><polygon class="os" points="164,56 173,74 164,88 155,74"/>',
  boat:
    '<path class="p" d="M126 94H198L186 112H138Z"/><polygon class="os" points="162,48 162,92 188,82"/><polygon class="gs" points="158,56 158,92 136,84"/><path class="t" d="M120 116Q138 110 156 116T196 116"/>',
};

const TWIST_SHAPES: Record<SatireTwist, string> = {
  clouds:
    '<path class="p" d="M98 36C93 36 91 29 97 27C99 20 109 19 114 24C120 20 130 23 129 31C134 33 131 39 125 39H100Z"/><path class="d" d="M114 40V56"/>',
  lightning:
    '<polygon class="os" points="116,24 104,46 114,46 106,66 128,40 118,40"/>',
  spotlight:
    '<polygon class="o" points="120,16 74,120 166,120"/><path class="d" d="M120 16L74 120M120 16L166 120"/>',
  orbit:
    '<ellipse class="d" cx="122" cy="52" rx="46" ry="14" transform="rotate(-14 122 52)"/><circle class="gs" cx="162" cy="42" r="4.5"/><circle class="os" cx="84" cy="60" r="3.5"/>',
  stairs:
    '<path class="k" d="M96 64H108V54H120V44H132V34H144"/><path class="d" d="M96 64L144 34"/>',
  curtain:
    '<path class="gs" d="M24 22Q44 48 30 88Q24 62 24 22Z"/><path class="os" d="M216 22Q196 48 210 88Q216 62 216 22Z"/>',
  rain:
    '<path class="p" d="M148 34C144 34 142 28 147 26C149 20 158 19 162 24C167 21 174 24 174 30C178 32 175 36 170 36H150Z"/><path class="t" d="M153 40L151 46M161 40L159 46M169 40L167 46"/>',
  stars:
    '<polygon class="os" points="114,24 116,30 122,30 117,34 119,40 114,36 109,40 111,34 106,30 112,30"/><path class="t" d="M92 34V40M89 37H95M136 30V36M133 33H139"/>',
};

const VALID_ACTOR_SET = new Set<string>(SATIRE_ACTORS);
const VALID_PROP_SET = new Set<string>(SATIRE_PROPS);
const VALID_TWIST_SET = new Set<string>(SATIRE_TWISTS);

export function parseSatireSceneToken(raw?: string): {
  actor: SatireActor;
  prop: SatireProp;
  twist: SatireTwist;
} | null {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw
    .trim()
    .toLowerCase()
    .split(/[:/|,\s]+/)
    .filter(Boolean);
  if (parts.length < 3) return null;
  const [actor, prop, twist] = parts;
  if (VALID_ACTOR_SET.has(actor) && VALID_PROP_SET.has(prop) && VALID_TWIST_SET.has(twist)) {
    return {
      actor: actor as SatireActor,
      prop: prop as SatireProp,
      twist: twist as SatireTwist,
    };
  }
  return null;
}

function inferModularScene(input: SatireArtInput): {
  actor: SatireActor;
  prop: SatireProp;
  twist: SatireTwist;
} {
  const explicit = parseSatireSceneToken(input.satireScene);
  if (explicit) return explicit;

  const text = `${input.title} ${input.curatorNote || ''} ${input.excerpt || ''}`.toLowerCase();
  const h = fnvHash(`${input.id}::${input.title}`);

  const actorPool: SatireActor[] = [];
  if (/(ai|llm|gpt|model|robot|algorithm|code|software|compute|机器|模型|算法|代码)/.test(text)) actorPool.push('robot');
  if (/(film|movie|cinema|director|camera|screenplay|电影|导演|镜头|纪录片)/.test(text)) actorPool.push('director');
  if (/(music|song|album|opera|jazz|symphony|sound|音乐|唱片|乐队|声音)/.test(text)) actorPool.push('musician');
  if (/(bank|money|finance|market|price|tax|econ|inflation|金融|银行|货币|经济|市场)/.test(text)) actorPool.push('banker');
  if (/(law|court|state|policy|government|vote|regulation|bureaucr|政治|制度|法律|政府|监管)/.test(text)) actorPool.push('bureaucrat');
  if (/(history|century|empire|war|ancient|archive|medieval|历史|帝国|古代|世纪|档案)/.test(text)) actorPool.push('historian');
  if (/(mind|conscious|self|soul|qualia|philosophy|thought|意识|哲学|自我|心智)/.test(text)) actorPool.push('philosopher');
  if (/(science|physics|biology|quantum|math|neuron|cell|experiment|科学|物理|生物|数学|量子|实验)/.test(text)) actorPool.push('scientist');
  if (/(owl|bird|animal|insect|goat|cat|nature|species|猫|鹅|鸟|动物|昆虫)/.test(text)) actorPool.push('goose', 'cat');
  if (/(mystery|secret|fraud|investigat|crime|truth|调查|真相|骗局|侦探)/.test(text)) actorPool.push('detective');
  if (/(child|school|friend|story|memory|童年|学校|孩子|记忆)/.test(text)) actorPool.push('kid');

  if (actorPool.length === 0) {
    const domainActors: Record<string, SatireActor[]> = {
      'art-music': ['musician', 'cat', 'director'],
      film: ['director', 'detective', 'cat'],
      finance: ['banker', 'bureaucrat', 'goose'],
      tech: ['robot', 'kid', 'detective'],
      science: ['scientist', 'goose', 'philosopher'],
      psychology: ['philosopher', 'cat', 'detective'],
      consciousness: ['philosopher', 'goose', 'scientist'],
      politics: ['bureaucrat', 'historian', 'goose'],
      history: ['historian', 'philosopher', 'detective'],
      writing: ['philosopher', 'cat', 'historian'],
    };
    actorPool.push(...(domainActors[input.domain] || ['philosopher', 'scientist', 'goose']));
  }

  const propPool: SatireProp[] = [];
  if (/(fair|law|court|judge|regime|equal|公平|法律|制度|天平)/.test(text)) propPool.push('scales');
  if (/(buy|cost|money|price|market|incentive|钱|成本|交易|经济)/.test(text)) propPool.push('vending');
  if (/(complex|system|bureaucr|maze|network|结构|系统|迷宫|程序)/.test(text)) propPool.push('labyrinth');
  if (/(media|tv|news|propaganda|voice|public|媒体|舆论|传播|声)/.test(text)) propPool.push('megaphone');
  if (/(star|space|future|vision|observe|universe|宇宙|观察|未来|远)/.test(text)) propPool.push('telescope');
  if (/(time|year|century|age|memory|history|时间|百年|记忆|长)/.test(text)) propPool.push('hourglass');
  if (/(freedom|trap|mind|control|captive|自由|囚|控制|笼)/.test(text)) propPool.push('cage');
  if (/(art|classic|myth|hero|monument|statue|经典|艺术|崇拜|雕像)/.test(text)) propPool.push('pedestal');
  if (/(write|book|essay|language|text|word|写作|语言|书|文本)/.test(text)) propPool.push('typewriter');
  if (/(engineer|build|tech|machine|design|chip|工程|技术|机器|设计)/.test(text)) propPool.push('blueprint');
  if (/(self|identity|illusion|perception|image|自我|身份|幻觉|镜)/.test(text)) propPool.push('mirror');
  if (/(journey|sea|travel|drift|migrate|远航|漂流|迁徙|旅)/.test(text)) propPool.push('boat');

  const actor = actorPool[h % actorPool.length];
  const prop =
    propPool.length > 0
      ? propPool[(h >>> 4) % propPool.length]
      : SATIRE_PROPS[(h >>> 4) % SATIRE_PROPS.length];
  const twist = SATIRE_TWISTS[(h >>> 9) % SATIRE_TWISTS.length];
  return { actor, prop, twist };
}

export function resolveSatireSceneId(input: SatireArtInput): string {
  if (BESPOKE_SATIRE_SCENES[input.id]) {
    return `bespoke:${input.id}`;
  }
  const { actor, prop, twist } = inferModularScene(input);
  return `${actor}:${prop}:${twist}`;
}

const SYMBOL_CLASS_ATTRS: Record<string, string> = {
  k: 'fill="none" stroke="var(--sa-ink)" stroke-width="1.8"',
  t: 'fill="none" stroke="var(--sa-ink)" stroke-width="1.15"',
  f: 'fill="var(--sa-ink)" stroke="none"',
  p: 'fill="var(--sa-paper)" stroke="var(--sa-ink)" stroke-width="1.7"',
  g: 'fill="var(--sa-sage-wash)" stroke="none"',
  gs: 'fill="var(--sa-sage)" stroke="var(--sa-ink)" stroke-width="1.45"',
  o: 'fill="var(--sa-ochre-wash)" stroke="none"',
  os: 'fill="var(--sa-ochre)" stroke="var(--sa-ink)" stroke-width="1.45"',
  d: 'fill="none" stroke="var(--sa-ink-soft)" stroke-width="1.15" stroke-dasharray="3 3"',
  h: 'fill="none" stroke="var(--sa-ink-soft)" stroke-width="1"',
};

function inlineSatireClassesForSymbol(fragment: string): string {
  return fragment.replace(/\bclass="([a-z]+)"/g, (m, cls) => SYMBOL_CLASS_ATTRS[cls] || m);
}

/**
 * Emits a compact, page-scoped SVG <symbol> sprite containing only the modular
 * satire actors/props/twists referenced by the given items. Uses CSS custom property
 * presentation attributes (var(--sa-*)) so light/dark themes inherit cleanly into
 * <use> shadow trees across all browsers.
 */
export function renderSatireSpriteForPicks(inputs: ReadonlyArray<SatireArtInput>): string {
  const actors = new Set<SatireActor>();
  const props = new Set<SatireProp>();
  const twists = new Set<SatireTwist>();

  for (const input of inputs) {
    if (BESPOKE_SATIRE_SCENES[input.id]) continue;
    const { actor, prop, twist } = inferModularScene(input);
    actors.add(actor);
    props.add(prop);
    twists.add(twist);
  }

  if (actors.size === 0 && props.size === 0 && twists.size === 0) {
    return '';
  }

  const symbols: string[] = [];
  for (const tw of twists) {
    symbols.push(`<symbol id="sa-t-${tw}" viewBox="0 0 240 152" stroke-linecap="round" stroke-linejoin="round">${inlineSatireClassesForSymbol(TWIST_SHAPES[tw])}</symbol>`);
  }
  for (const ac of actors) {
    symbols.push(`<symbol id="sa-a-${ac}" viewBox="0 0 240 152" stroke-linecap="round" stroke-linejoin="round">${inlineSatireClassesForSymbol(ACTOR_SHAPES[ac])}</symbol>`);
  }
  for (const pr of props) {
    symbols.push(`<symbol id="sa-p-${pr}" viewBox="0 0 240 152" stroke-linecap="round" stroke-linejoin="round">${inlineSatireClassesForSymbol(PROP_SHAPES[pr])}</symbol>`);
  }

  return `<svg class="sr-only" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg"><defs>${symbols.join('')}</defs></svg>`;
}

export function renderSatireArtSvg(
  input: SatireArtInput,
  options?: { useSprite?: boolean }
): string {
  const sceneId = resolveSatireSceneId(input);

  if (BESPOKE_SATIRE_SCENES[input.id]) {
    return (
      `<svg class="kw-bento-art-svg kw-satire-svg" viewBox="0 0 240 152" data-satire-scene="${escapeAttr(sceneId)}">` +
      BESPOKE_SATIRE_SCENES[input.id] +
      '</svg>'
    );
  }

  const { actor, prop, twist } = inferModularScene(input);
  const h = fnvHash(`${input.id}::${input.title}`);
  const washX1 = 64 + (h % 28);
  const washY1 = 70 + ((h >>> 3) % 18);
  const washX2 = 152 + ((h >>> 6) % 26);
  const washY2 = 66 + ((h >>> 8) % 22);
  const swapWash = (h & 1) === 1;
  const gX = swapWash ? washX2 : washX1;
  const gY = swapWash ? washY2 : washY1;
  const oX = swapWash ? washX1 : washX2;
  const oY = swapWash ? washY1 : washY2;
  const groundCurve = 117 + ((h >>> 11) % 5);

  const layers = options?.useSprite
    ? `<use href="#sa-t-${twist}"/><use href="#sa-a-${actor}"/><use href="#sa-p-${prop}"/>`
    : TWIST_SHAPES[twist] + ACTOR_SHAPES[actor] + PROP_SHAPES[prop];

  const inner =
    `<ellipse class="g" cx="${gX}" cy="${gY}" rx="48" ry="34"/>` +
    `<ellipse class="o" cx="${oX}" cy="${oY}" rx="42" ry="30"/>` +
    `<path class="h" d="M22 122Q120 ${groundCurve} 218 122"/>` +
    layers;

  return (
    `<svg class="kw-bento-art-svg kw-satire-svg" viewBox="0 0 240 152" data-satire-scene="${escapeAttr(sceneId)}">` +
    inner +
    '</svg>'
  );
}
