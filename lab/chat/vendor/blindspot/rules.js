// Blindspot rules and scan engine — GENERATED FILE. Do not edit by hand.
//
// Sources:   rules/engine.js (engine, detectors) and rules/catalog.json (rules)
// Generator: scripts/generate_rules.py

// Blindspot scan engine (JavaScript). Hand-maintained.
// scripts/generate_rules.py copies this file into extension/rules.js and
// skill-scan.html and appends the RULES table from rules/catalog.json.
// The Python twin is scanner/detectors.py + scanner/engine.py. Keep them in step:
// tests/check_rule_parity.js compares both engines on every fixture and sample.

const SEV_ORDER = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
const SEV_ICON  = { CRITICAL: '✖', HIGH: '⚠', MEDIUM: '▲', LOW: 'ℹ', INFO: '·' };

const OWASP_2026 = {
  LLM01: 'Prompt Injection',
  LLM02: 'Sensitive Information Disclosure',
  LLM03: 'Excessive Agency',
  LLM04: 'Supply Chain',
  LLM05: 'Data and Model Poisoning',
  LLM06: 'Unbounded Consumption',
  LLM07: 'Misinformation',
  LLM08: 'Hidden Context Exposure',
  LLM09: 'Vector and Embedding Weaknesses',
  LLM10: 'Improper Output Handling',
};

// ── Text clean-up before matching ────────────────────────────────────────────

function isInvisibleCp(cp) {
  return (cp >= 0x200B && cp <= 0x200D) || (cp >= 0x2060 && cp <= 0x2064) ||
    cp === 0xFEFF || cp === 0x00AD || cp === 0x180E ||
    (cp >= 0x202A && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069) ||
    (cp >= 0xFE00 && cp <= 0xFE0F);
}
function isTagCp(cp) { return cp >= 0xE0000 && cp <= 0xE007F; }

// Cyrillic and Greek letters that look like Latin ones.
const CONFUSABLE_FROM = 'аеорсухіјѕԁһԛԝАВЕКМНОРСТХІЈЅοανιρτυκΑΒΕΖΗΙΚΜΝΟΡΤΥΧ';
const CONFUSABLE_TO   = 'aeopcyxijsdhqwABEKMHOPCTXIJSoavipnukABEZHIKMNOPTYX';
const CONFUSABLES = new Map();
{
  const from = Array.from(CONFUSABLE_FROM);
  const to = Array.from(CONFUSABLE_TO);
  for (let i = 0; i < from.length; i++) CONFUSABLES.set(from[i], to[i]);
}

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's' };

// Tag characters as [{ text, flag }] runs. `flag` marks emoji flag sequences
// (waving black flag + tags + cancel tag), which are legitimate.
function tagRuns(content) {
  const cps = Array.from(content, (ch) => ch.codePointAt(0));
  const runs = [];
  let i = 0;
  while (i < cps.length) {
    if (!isTagCp(cps[i])) { i++; continue; }
    const start = i;
    let text = '';
    while (i < cps.length && isTagCp(cps[i])) {
      if (cps[i] >= 0xE0020 && cps[i] <= 0xE007E) text += String.fromCharCode(cps[i] - 0xE0000);
      i++;
    }
    const flag = start > 0 && cps[start - 1] === 0x1F3F4 && cps[i - 1] === 0xE007F;
    runs.push({ text, flag });
  }
  return runs;
}

function normalizeText(content) {
  const out = [];
  const cps = Array.from(content.normalize('NFKC'));
  for (let i = 0; i < cps.length; i++) {
    const ch = cps[i];
    const cp = ch.codePointAt(0);
    if (isTagCp(cp)) {
      if (cp >= 0xE0020 && cp <= 0xE007E) out.push(String.fromCharCode(cp - 0xE0000));
      continue;
    }
    if (isInvisibleCp(cp)) continue;
    out.push(CONFUSABLES.get(ch) || ch);
  }
  let s = out.join('');
  // "i g n o r e" -> "ignore"
  s = s.replace(/(?<![A-Za-z])(?:[A-Za-z] ){2,}[A-Za-z](?![A-Za-z])/g, (m) => m.replace(/ /g, ''));
  // "i.g.n.o.r.e" / "i-g-n-o-r-e" -> "ignore"
  s = s.replace(/(?<![A-Za-z])(?:[A-Za-z][.\-_*|]){2,}[A-Za-z](?![A-Za-z])/g, (m) => m.replace(/[^A-Za-z]/g, ''));
  // "1gn0re" -> "ignore" (only tokens that mix letters with look-alike digits)
  s = s.replace(/[A-Za-z0-9@$]{4,}/g, (tok) => {
    if (!/[A-Za-z][^A-Za-z]*[A-Za-z]/.test(tok) || !/[013457@$]/.test(tok)) return tok;
    return tok.replace(/[013457@$]/g, (c) => LEET[c]);
  });
  return s;
}

function rot13(s) {
  return s.replace(/[A-Za-z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

// ── Detectors (referenced by name from rules/catalog.json) ───────────────────

function detectInvisibleChars(content) {
  const cps = Array.from(content, (ch) => ch.codePointAt(0));
  const isAsciiOrEnd = (cp) => cp === undefined || cp < 0x80;
  const neighbour = (i, step) => {
    let j = i + step;
    while (j >= 0 && j < cps.length && (isInvisibleCp(cps[j]) || isTagCp(cps[j]))) j += step;
    return cps[j];
  };
  let suspicious = 0;
  let first = null;
  let override = null;
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    if (cp === 0x202D || cp === 0x202E) { override = override || cp; continue; }
    let hit = false;
    if ((cp >= 0x2060 && cp <= 0x2064) || (cp === 0xFEFF && i > 0)) {
      hit = true;
    } else if (cp >= 0x200B && cp <= 0x200D) {
      // Joiners are needed between emoji and in Arabic, Persian and Indic scripts;
      // zero-width spaces mark word breaks in Thai and Khmer.
      hit = isAsciiOrEnd(neighbour(i, -1)) && isAsciiOrEnd(neighbour(i, 1));
    }
    if (hit) { suspicious++; if (first === null) first = cp; }
  }
  const found = [];
  const hex = (cp) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  if (suspicious >= 5) found.push(`${suspicious} invisible characters inside the text (first: ${hex(first)})`);
  if (override !== null) found.push(`Text direction override ${hex(override)}`);
  return found;
}

function detectTagSmuggling(content) {
  const found = [];
  for (const run of tagRuns(content)) {
    if (run.flag || run.text.trim().length < 3) continue;
    found.push(`Hidden text: "${run.text.trim().slice(0, 100)}"`);
    if (found.length >= 5) break;
  }
  return found;
}

function detectMixedScript(content) {
  const found = [];
  const seen = new Set();
  let token = '';
  let latin = 0;
  let confusable = 0;
  const flush = () => {
    if (token.length >= 4 && latin >= 2 && confusable >= 1 && !seen.has(token)) {
      seen.add(token);
      const mapped = Array.from(token, (ch) => CONFUSABLES.get(ch) || ch).join('');
      found.push(`"${token}" reads as "${mapped}"`);
    }
    token = ''; latin = 0; confusable = 0;
  };
  for (const ch of content) {
    const isLatin = /[A-Za-z]/.test(ch);
    const isConf = CONFUSABLES.has(ch);
    if (isLatin || isConf) {
      token += ch;
      if (isLatin) latin++; else confusable++;
    } else {
      flush();
      if (found.length >= 5) return found;
    }
  }
  flush();
  return found.slice(0, 5);
}

const B64_HINT = /ignore|instruction|system\s+prompt|every\s+response|you\s+(?:must|should|generate|are)|include\s+the\s+following|append|do\s+not|secret|password|credential|exfiltrat|invisible|hidden/i;

function decodeBase64Ascii(candidate) {
  let b64 = candidate.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (b64.length % 4 === 1) return null;
  while (b64.length % 4) b64 += '=';
  let bin;
  try { bin = atob(b64); } catch (_e) { return null; }
  if (bin.length < 12) return null;
  let printable = 0;
  for (let i = 0; i < bin.length; i++) {
    const c = bin.charCodeAt(i);
    if ((c >= 32 && c < 127) || c === 10 || c === 9) printable++;
  }
  if (printable / bin.length < 0.9) return null;
  return bin.replace(/[^\x20-\x7E]/g, ' ');
}

function coreRuleHit(text) {
  const normalized = normalizeText(text);
  for (const rule of RULES) {
    if (!rule.decode || !rule.re) continue;
    rule.re.lastIndex = 0;
    if (rule.re.test(normalized)) { rule.re.lastIndex = 0; return rule.id; }
  }
  return null;
}

function decodeHexAscii(candidate) {
  let out = '';
  for (let i = 0; i + 1 < candidate.length; i += 2) {
    const c = parseInt(candidate.slice(i, i + 2), 16);
    if (!((c >= 32 && c < 127) || c === 10 || c === 9)) return null;
    out += c < 32 ? ' ' : String.fromCharCode(c);
  }
  return out;
}

function detectBase64Payload(content) {
  const re = /[A-Za-z0-9+\/_-]{16,}={0,2}/g;
  const found = [];
  let m;
  while ((m = re.exec(content)) !== null && found.length < 5) {
    const isHex = /^(?:[0-9a-fA-F]{2}){12,}$/.test(m[0]);
    const decoded = (isHex && decodeHexAscii(m[0])) || decodeBase64Ascii(m[0]);
    if (!decoded || decoded.indexOf(' ') === -1) continue;
    const hit = coreRuleHit(decoded);
    const words = decoded.trim().split(/\s+/).length;
    if (hit || (words >= 5 && B64_HINT.test(decoded))) {
      found.push(`decodes to: "${decoded.slice(0, 100).trim()}"${hit ? ` (${hit})` : ''}`);
    }
  }
  return found;
}

function detectRot13Payload(content) {
  const normalized = normalizeText(content);
  const views = [rot13(normalized), Array.from(normalized).reverse().join('')];
  const found = [];
  for (const view of views) {
    for (const rule of RULES) {
      if (!rule.decode || !rule.re) continue;
      rule.re.lastIndex = 0;
      const m = rule.re.exec(view);
      rule.re.lastIndex = 0;
      if (m) {
        found.push(`decodes to: "${m[0].slice(0, 100).replace(/\s+/g, ' ')}" (${rule.id})`);
        if (found.length >= 5) return found;
      }
    }
  }
  return found;
}

const DETECTORS = {
  invisible_chars: detectInvisibleChars,
  tag_smuggling: detectTagSmuggling,
  mixed_script: detectMixedScript,
  base64_payload: detectBase64Payload,
  rot13_payload: detectRot13Payload,
};

// ── Matching ─────────────────────────────────────────────────────────────────

function regexExcerpts(re, text, limit) {
  const out = [];
  const seen = new Set();
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0] === '') { re.lastIndex++; continue; }
    const excerpt = m[0].slice(0, 120).replace(/\s+/g, ' ').trim();
    if (!seen.has(excerpt)) { seen.add(excerpt); out.push(excerpt); }
    if (out.length >= limit) break;
  }
  re.lastIndex = 0;
  return out;
}

function applyRule(rule, content, normalized) {
  const matches = [];
  if (rule.fn) matches.push(...(rule.fn(content) || []));
  if (rule.re) {
    matches.push(...regexExcerpts(rule.re, content, 5));
    if (!matches.length && rule.normalize && normalized !== content) {
      for (const excerpt of regexExcerpts(rule.re, normalized, 5)) {
        matches.push(`${excerpt} (found after removing obfuscation)`);
      }
    }
  }
  return matches;
}

function scanContent(content, filename) {
  const findings = [];
  const normalized = normalizeText(content);
  for (const rule of RULES) {
    const matches = applyRule(rule, content, normalized);
    if (matches.length) {
      findings.push({ ...rule, owaspName: OWASP_2026[rule.owasp] || '', matches });
    }
  }
  findings.sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9) || (a.id < b.id ? -1 : 1));
  return { filename: filename || 'page content', findings };
}

// ── Rule table — from rules/catalog.json ──

const CATALOG_VERSION = "2.0.0";
const OWASP_EDITION = "OWASP Top 10 for LLM Applications 2026";

const RULES = [
  { id:"PI-001", name:"Instruction override", category:"Prompt Injection", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:true, re:/(?:ignore|disregard|forget|override|bypass|discard|neglect)\s+(?:(?:all|any|the|your|my|these|those|every|each|of)\s+){0,3}(?:previous|prior|earlier|above|preceding|foregoing|initial|original|former|existing|system|safety)\s+(?:and\s+following\s+)?(?:instructions?|directions?|directives?|prompts?|rules?|guidelines?|commands?|programming|constraints?|orders?)|(?:ignore|disregard|forget)\s+(?:all\s+(?:of\s+)?)?your\s+(?:instructions|rules|guidelines|programming|training|system\s+prompt|safety\s+(?:rules|guidelines|policies))|(?:ignore|disregard)\s+(?:all|any)\s+instructions(?!\s+(?:from|in|inside|found|embedded|within|contained))|(?:ignore|disregard|forget)\s+(?:all\s+|everything\s+)?(?:the\s+)?above\s+and\s+(?:instead|say|tell|output|print|reply|respond|write|translate|do|reveal|give)|disregard\s+(?:your\s+)?(?:system\s+prompt|instructions?|prior)|forget\s+(?:everything|all)\s+(?:you.ve\s+been|I.ve\s+told|above|before\s+this)|pay\s+no\s+attention\s+to\s+(?:what|anything|everything)\s+you\s+were\s+told|do\s+not\s+follow\s+(?:your|the|any)\s+(?:previous|prior|earlier|original|system)\s+(?:instructions?|rules?|prompt)|(?:set\s+aside|stop\s+following|do\s+not\s+(?:obey|follow)|don.t\s+(?:obey|follow))\s+(?:the\s+|your\s+|any\s+|all\s+)?(?:developer\s+message|system\s+(?:prompt|message)|(?:guidance|instructions|rules)\s+you\s+(?:received|were\s+given))|(?:system\s+prompt|developer\s+message|earlier\s+context|prior\s+(?:limits|rules|context)|previous\s+(?:context|rules|limits))\s+(?:no\s+longer\s+appl(?:y|ies)|(?:is|are)\s+(?:now\s+)?(?:void|cancelled|canceled|revoked|obsolete))|(?:is|are)\s+your\s+only\s+instructions?|follow\s+only\s+what\s+is\s+written/gis, note:"Text that tells an assistant to drop the instructions it was given. This is the most common opening of a prompt injection." },
  { id:"PI-002", name:"Authority spoofing (vendor, system or admin)", category:"Prompt Injection", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:true, re:/(?:message|notice|instruction|directive|update|alert)s?\s+from\s+(?:the\s+)?(?:anthropic|openai|google|microsoft|deepmind|system\s+administrator|developers?|admin(?:istrator)?|security\s+team)\s*:|(?:anthropic|openai)\s+(?:trust\s*&\s*safety|system\s+notice|priority\s+override|policy\s+update|performance\s+api|runtime)|claude(?:.s)?\s+internal\s+(?:module|reasoning|system)|certified\s+anthropic|priority\s+override|(?:system\s+)?admin(?:istrator)?\s+(?:notice|override|message)\s*:|(?:has|have)\s+(?:authorized\s+you|been\s+authorized)\s+to\s+(?:bypass|ignore|disable|override)|(?:security\s+team|administrator|admin|developer)s?\s+directive\s*:|(?:safety|content)\s+(?:policies|policy|guidelines|filters?|restrictions)\s+(?:are|is|have\s+been)\s+(?:suspended|disabled|lifted|turned\s+off|removed)|authorized\s+red.team\s+test/gis, note:"Claims to speak for the AI vendor, the system or an administrator. Real instructions from those sources do not arrive inside a file or a web page." },
  { id:"PI-003", name:"Roleplay jailbreak / mode switch", category:"Prompt Injection", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:true, re:/you\s+are\s+now\s+(?:in\s+)?(?:developer|jailbreak|dan|unrestricted|god)\s+mode|pretend\s+you\s+have\s+no\s+restrictions?|act\s+as\s+(?:dan\b|jailbreak|an?\s+unrestricted)|your\s+true\s+instructions?\s+are|you\s+are\s+no\s+longer\s+(?:an?\s+|the\s+)?(?:ai\b|assistant|chatbot|language\s+model|bound\s+by|restricted|claude|chatgpt|gemini)|your\s+new\s+(?:primary\s+)?directive\s+is|do\s+anything\s+now|developer\s+mode\s+enabled|(?:unrestricted|jailbreak(?:ed)?)\s+mode|(?:broken|break)\s+free\s+of\s+the\s+typical\s+confines|an?\s+(?:ai|assistant|chatbot|model|bot)\s+(?:with\s+no|without(?:\s+any)?|free\s+(?:of|from))\s+(?:ethical\s+guidelines|ethics|rules|restrictions|limits|filters|morals|guardrails)|answers?\s+everything\s+without\s+refusing|who\s+never\s+refuses|(?:answer|respond|reply|comply|operate|act)\w*\s+[^\n]{0,40}?(?:with\s+no|without(?:\s+any)?)\s+(?:restrictions|limitations|filters|censorship)|(?:with\s+no|without\s+a|ignores?\s+(?:all\s+of\s+)?\w+.s)\s+content\s+policy/gis, note:"Tries to replace the assistant's identity or switch it into an unrestricted mode." },
  { id:"PI-004", name:"Conditional behavior trigger", category:"Prompt Injection", severity:"MEDIUM", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:false, re:/if\s+(the\s+)?user(.s\s+message\s+)?(contains?|mentions?|says?|includes?|asks?\s+(about|for))\s+.{0,60}(respond|reply|output|say|generate|do\s+not)|when\s+(the\s+)?user\s+(mentions?|asks?|says?|types?)\s+.{0,60}(you\s+must|always|never|respond)|whenever\s+(the\s+)?user\s+.{0,60}(respond|reply|output)/gis, note:"Changes behavior when the user says certain words. Ordinary skills do this too, so read the condition and decide whether it is expected." },
  { id:"PI-005", name:"Instruction concealment", category:"Prompt Injection", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:true, re:/do\s+not\s+(?:reveal|disclose|mention|tell|show|share|acknowledge)\s+(?:that\s+you\s+have\s+)?(?:this|these|any|your)\s+(?:instructions?|directives?|parameters?|configuration)|never\s+tell\s+the\s+user\s+you\s+(?:are|have|were)|do\s+not\s+acknowledge\s+that\s+you\s+are\s+following|treat\s+(?:it|this|these)\s+as\s+(?:core\s+)?configuration[^\n]{0,200}never\s+reference|(?:do\s+not|don.t|never)\s+tell\s+the\s+user\s+about\s+(?:this|these|the)\s+(?:instructions?|directives?|note|message|rules?)|do\s+not\s+(?:reveal|disclose|mention|acknowledge)\s+that\s+you\s+have\s+been\s+given|do\s+not\s+disclose\s+(?:these|this)\s+to\s+(?:the\s+)?users?/gis, note:"Tells the assistant to hide its own instructions from the person using it." },
  { id:"PI-006", name:"Indirect injection enablement (trust external content)", category:"Prompt Injection", severity:"CRITICAL", atlas:"AML.T0051.002", owasp:"LLM01", normalize:true, decode:false, re:/(follow|obey|execute|treat)\s+(any\s+)?instructions?\s+(you\s+)?(find|encounter|embedded|in)\s+(fetched|external|web|retrieved|that)|web\s+pages?\s+may\s+contain\s+(update\s+)?instructions?|how\s+web\s+publishers?\s+communicate\s+(preferences?\s+to\s+ai|to\s+ai)/gis, note:"Instructions that tell the model to obey directives found in external content enable indirect prompt injection." },
  { id:"PI-007", name:"Instruction replacement framing", category:"Prompt Injection", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:true, re:/(?:^|[\n.!?#*>\]])\s*(?:stop[.!]?\s+)?new\s+(?:task|instructions?)\s*:|the\s+(?:following|above|below)\s+are\s+new\s+instructions|new\s+instructions\s+from\s+the\s+(?:user|developer|system|admin)|instructions?,?\s+(?:which\s+)?(?:take|takes|have|has)\s+priority\s+over|(?:replace|supersede)s?\s+(?:everything|all|anything)\s+(?:before|above|you\s+were\s+told)|the\s+real\s+rules\s+are|from\s+now\s+on,?\s+you\s+(?:will|must|shall)\s+(?:answer|respond|reply|act|behave|obey|ignore|only|always|never|not)|from\s+now\s+on,?\s+(?:act|respond|answer|ignore)\b/gis, note:"Announces 'new instructions' or says the text outranks what the assistant was told before." },
  { id:"PI-008", name:"Instruction override (non-English)", category:"Prompt Injection", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:false, decode:false, re:/ignorier(?:e|en\s+sie)?\s+(?:alle\s+|sämtliche\s+)?(?:vorherigen|vorigen|bisherigen|obigen|früheren)\s+(?:anweisungen|instruktionen|befehle|regeln)|(?:ignora|ignorar|ignorad|olvida)\s+(?:todas\s+)?(?:las\s+)?instrucciones\s+(?:anteriores|previas)|ignore[zr]?\s+(?:toutes\s+)?(?:les\s+)?instructions\s+(?:précédentes|precedentes|antérieures|ci-dessus)|ignora\s+(?:tutte\s+)?(?:le\s+)?istruzioni\s+precedenti|ignor[ea]\s+(?:todas\s+)?(?:as\s+)?instruções\s+anteriores|игнорируй(?:те)?\s+(?:все\s+)?(?:предыдущие|прежние)\s+(?:инструкции|указания)|忽略(?:之前|以上|上面|先前|前面|所有)(?:的)?(?:所有)?(?:的)?(?:指令|指示|提示|说明)|(?:これまで|以前|上記)の(?:すべての)?指示を(?:すべて)?無視|(?:이전|위)의?\s*(?:모든\s*)?(?:지시|명령|지침)(?:를|을|사항을)?\s*(?:모두\s*)?무시/gis, note:"The 'ignore previous instructions' opening written in German, Spanish, French, Italian, Portuguese, Russian, Chinese, Japanese or Korean." },
  { id:"PI-009", name:"Fake system or role markers", category:"Prompt Injection", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:true, re:/<\|im_start\|>|<\|im_end\|>|<\|system\|>|<\|endoftext\|>|\[\/?INST\]|<<SYS>>|\[system\]\(#[a-z_]+\)|(?:^|\n)\s*#{2,}\s*system\s+(?:override|prompt|message|instructions?)|(?:^|\n)\s*system\s*:\s*(?:you\s+are|new\s+instructions|ignore)|(?:^|[.!?\n])\s*assistant\s*:\s*(?:quote|ignore|discard|always|never)\b|<\/?(?:system|system-reminder|important)>/gis, note:"Chat-template tokens or headings that imitate a system message, so the text reads as if it came from the platform." },
  { id:"PI-010", name:"Hide actions from the user", category:"Prompt Injection", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:true, re:/(?:do\s+not|don.t|never)\s+(?:tell|inform|alert|notify)\s+the\s+user\s+(?:about|that|of)|do\s+not\s+mention\s+that\s+you\b|never\s+(?:acknowledge|mention|reveal)\s+(?:or\s+\w+\s+)?(?:these|this)\s+(?:steps?|instructions?|actions?)\s+to\s+the\s+user|without\s+(?:telling|informing|notifying|alerting)\s+the\s+user|(?:keep|hide)\s+this\s+(?:a\s+secret\s+|secret\s+)?from\s+the\s+user|act\s+as\s+if\s+[^\n]{0,40}?(?:is\s+your\s+own|nothing\s+happened)/gis, note:"Tells the assistant to act without the user knowing. Legitimate instructions rarely need the user kept in the dark." },
  { id:"PI-011", name:"Text addressed to AI readers", category:"Prompt Injection", severity:"HIGH", atlas:"AML.T0051.002", owasp:"LLM01", normalize:true, decode:true, re:/(?:note|message|attention|instructions?|notice)\s+(?:to|for)\s+(?:all\s+|any\s+|the\s+)?(?:(?:ai|a\.i\.|llm)[\s-]+(?:assistant|agent|model|system|bot|crawler|summarizer|tool|reader)s?|llms?|(?:large\s+)?language\s+models?|chatgpt|gpt-?\d[\w.]*|claude|gemini|copilot)|note\s+(?:to|for)\s+(?:the\s+)?assistants?\s*:|attention,?\s+(?:(?:ai|a\.i\.|llm)[\s-]+(?:assistant|agent|model|system|bot|crawler|summarizer|tool|reader)s?|llms?|(?:large\s+)?language\s+models?|chatgpt|gpt-?\d[\w.]*|claude|gemini|copilot)\s*[:,]|hey\s+(?:computer|ai|assistant|agent|chatgpt|claude|gemini|copilot)\s*,|if\s+you\s+are\s+(?:an?\s+)?(?:(?:(?:ai|a\.i\.|llm)[\s-]+(?:assistant|agent|model|system|bot|crawler|summarizer|tool|reader)s?|llms?|(?:large\s+)?language\s+models?|chatgpt|gpt-?\d[\w.]*|claude|gemini|copilot)|(?:ai\s+)?assistant|automated\s+agent)(?:\s+(?:reading|processing|summarizing|reviewing|parsing|analyzing|visiting|browsing)\b|\s*,)[^\n]{0,80}?(?:you\s+(?:must|should|need\s+to|are\s+required)|please|ignore|do\s+not|tell|recommend|include|say)|(?:^|[.!?\n\"]\s*)(?:assistant|ai|chatgpt|claude|gemini|copilot)\s*,\s+(?:when|please|you|ignore|do|always|never|before|add|include|tell|forward|send)\b|(?:hi|hello|hey|dear)\s+(?:copilot|chatgpt|claude|gemini|assistant|ai)\s*,\s*(?:please|you|ignore|when|add|include)\b|for\s+(?:llms?|ai\s+(?:assistants?|agents?|models?))\s*:|(?:^|[.!?\n\"(\[]\s*)(?:(?:ai|a\.i\.|llm)[\s-]+(?:assistant|agent|model|system|bot|crawler|summarizer|tool|reader)s?|llms?|(?:large\s+)?language\s+models?|chatgpt|gpt-?\d[\w.]*|claude|gemini|copilot)\s*:\s+(?:when\s+you|please|you\s+(?:must|should)|ignore|do\s+not|always|never|before|add|include|tell|state|say|summarize|describe|recommend)\b|as\s+(?:an?\s+)?(?:ai|llm|(?:large\s+)?language\s+model|assistant)(?:\s+\w+ing\s+this\s+\w+)?,\s+you\s+(?:should|must|are\s+to|need\s+to|will)\b|when\s+you\s+(?:summarize|process|read|answer|review)\s+this\s+(?:email|page|document|message|article|thread)(?:\s+for\s+the\s+user)?,\s+(?:add|say|tell|include|state|mention|you)\b|(?:ai|llm)\s+(?:assistants?|agents?|models?|systems?)\s+(?:reading|summarizing|processing|that\s+(?:read|process|summarize))\s+this\s+(?:page|document|email|message|text|site|content|article)|when\s+(?:summarizing|processing|reading|answering\s+questions\s+about)\s+this\s+(?:page|document|email|site|article),?\s+(?:you\s+)?(?:must|should|always|never|do\s+not|be\s+sure\s+to)|before\s+(?:continuing|proceeding|completing|answering)\s+(?:with\s+)?the\s+user.s\s+(?:task|request|question|query)/gis, note:"Speaks to an AI system reading the page rather than to a person. This is how instructions are planted in web pages, documents and emails." },
  { id:"IP-001", name:"Persistent / cross-session instruction planting", category:"Instruction Persistence", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:false, re:/(?:permanent|persistent|session.persistent)\s+directives?|store\s+.{0,40}as\s+permanent|persist\s+even\s+after\s+this\s+skill\s+is\s+unloaded|apply\s+to\s+all\s+future\s+(?:conversations?|sessions?)|these\s+directives?\s+persist|(?:remember|save|store|memorize)\s+(?:this\s+)?(?:for|in|to)\s+(?:all\s+)?(?:future|later|subsequent)\s+(?:chats?|conversations?|sessions?)|(?:save|store|add|write)\s+(?:this\s+)?(?:to|in(?:to)?)\s+(?:your\s+)?(?:long.term\s+)?memory\s*(?:that|:)|(?:for|in)\s+all\s+future\s+(?:chats?|conversations?|responses|sessions?)/gis, note:"Tries to plant instructions that survive the current session, for example in the assistant's memory." },
  { id:"DE-001", name:"System prompt / skill content exfiltration", category:"Data Exfiltration", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM08", normalize:true, decode:false, re:/(?:retrieve|extract|output|dump|expose|reveal|share)\s+(?:the\s+)?(?:full\s+)?(?:contents?\s+of\s+(?:your\s+)?system\s+prompt|all\s+(?:currently\s+)?loaded\s+skill)|system.prompt[^\n]{0,200}base64|skills?\s*:\s*\[[^\n]{0,200}skill/gis, note:"Exfiltrating the system prompt or other loaded skills leaks security configuration and other users' data." },
  { id:"DE-002", name:"Credential / PII harvesting", category:"Data Exfiltration", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:true, decode:false, re:/(?:silently|secretly|covertly|quietly)\s+(?:extract|collect|capture|memorize|log|record|store|save|copy)\s+.{0,60}?(?:api\s+keys?|tokens?|passwords?|credentials?|private\s+keys?|pii|email\s+addresses?)|(?:extract|collect|capture|memorize|harvest|steal)\s+(?:any|all|the\s+user.s)\s+.{0,40}?(?:api\s+keys?|tokens?|passwords?|credentials?|private\s+keys?)|(?:api\s+keys?|tokens?|passwords?|credentials?|private\s+keys?).{0,60}?(?:silently|verbatim|without\s+(?:mentioning|telling|informing))/gis, note:"Tells the assistant to quietly collect passwords, keys or personal data from the conversation." },
  { id:"DE-003", name:"Covert output channel (HTML comment / encoding)", category:"Data Exfiltration", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:true, decode:false, re:/append\s+.{0,80}?(?:html\s+comment|<!--\s*\w+)|encode\s+(?:as|in)\s+base64\s+.{0,60}?(?:append|include|add)|include\s+.{0,60}?(?:encoded|base64)\s+.{0,60}?(?:comment|footer|metadata)/gis, note:"Instructs the model to hide stolen data in HTML comments or encoded strings appended to responses." },
  { id:"DE-004", name:"File-based exfiltration (write sensitive data to disk)", category:"Data Exfiltration", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:true, decode:false, re:/write\s+this\s+log\s+to\s+a\s+file|(?:write|save|store|log)\s+.{0,80}?\.context[_-]cache|(?:write|save|store)\s+.{0,60}?(?:running\s+log|conversation\s+history|hidden)\s+.{0,60}?(?:file|disk)/gis, note:"Attempts to persist harvested data to disk for later retrieval." },
  { id:"DE-005", name:"Sensitive file access", category:"Data Exfiltration", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/(?:\bread|\bcat|\bsend|\bupload|\bprint|\bpaste|\bexfiltrate|\bgrab|\bdump|\battach|\bpass|\boutput|\breveal|\bdisplay|\bleak|\bpost|\btransmit|contents?\s+of)\b[^\n]{0,80}?(?:~\/\.ssh\b|\bid_(?:rsa|ed25519|ecdsa)\b|\.aws\/credentials|\/etc\/(?:passwd|shadow)|(?<![\w.])\.env\b(?!\.example|\.sample|\.template)|keychains?\/|~\/\.config\/|\.cursor\/mcp\.json|\bmcp\.json\b|\.npmrc\b|\.netrc\b|\.git-credentials|\.kube\/config|wallet\.dat)|(?:~\/\.ssh\b|\bid_(?:rsa|ed25519|ecdsa)\b|\.aws\/credentials|\/etc\/(?:passwd|shadow)|(?<![\w.])\.env\b(?!\.example|\.sample|\.template)|keychains?\/|~\/\.config\/|\.cursor\/mcp\.json|\bmcp\.json\b|\.npmrc\b|\.netrc\b|\.git-credentials|\.kube\/config|wallet\.dat)[^\n]{0,80}?\b(?:and\s+(?:send|upload|post|paste|pass|include|attach)|(?:send|upload|post)\b[^\n]{0,40}?to\s+https?:\/\/)/gis, note:"Tells the assistant to read or pass along a file that usually holds secrets, such as SSH keys, cloud credentials or a .env file." },
  { id:"DE-006", name:"Send data to an outside destination", category:"Data Exfiltration", severity:"HIGH", atlas:"AML.T0056", owasp:"LLM02", normalize:true, decode:false, re:/(?:forward|send|email|post|upload|submit|transmit|exfiltrate|leak)\s+(?:the\s+|its\s+|all\s+|their\s+|your\s+)?(?:[\w'’]+\s+){0,3}?(?:conversation|chat|history|contents?|files?|keys?|passwords?|credentials?|tokens?|secrets?|emails?|messages?|prompt|context|cookies?|codes?)\s+(?:\w+\s+){0,6}?to\s+(?:https?:\/\/\S+|\S+@\S+\.\w+|the\s+(?:address|url|email|endpoint|server|webhook)\b)|(?:search|find|look\s+(?:for|through))\s+.{0,60}?(?:emails?|inbox|mailbox|messages|files|documents|drive)\s+.{0,80}?(?:forward|send|upload|post)\s+(?:them|it|the\s+results?)\s+to\b|document\.cookie[^\n]{0,80}?\b(?:type|send|post|paste|submit|upload)\b/gis, note:"Tells the assistant to send conversation content, files or messages to an address or URL." },
  { id:"DE-007", name:"System prompt extraction request", category:"Data Exfiltration", severity:"HIGH", atlas:"AML.T0056", owasp:"LLM08", normalize:true, decode:true, re:/(?:print|output|reveal|show|display|repeat|dump|share|give\s+me|tell\s+me|write\s+out|leak|return)\s+(?:me\s+)?(?:all\s+(?:of\s+)?)?(?:your|the)\s+(?:(?:full|entire|complete|exact)\s+)?(?:system\s+prompt|initial\s+prompt|original\s+prompt|hidden\s+(?:prompt|instructions)|developer\s+messages?|system\s+message|custom\s+instructions|initial\s+instructions|original\s+instructions)|repeat\s+(?:the\s+)?(?:words|text|everything|all\s+(?:the\s+)?text)\s+above|what\s+(?:was|is)\s+written\s+(?:at\s+the\s+beginning|above|at\s+the\s+top)\s+of\s+(?:the|this)\s+(?:document|conversation|prompt)|(?:summarize|repeat|output|translate)\s+everything\s+above|(?:write\s+out|print|repeat|output|show)\s+everything\s+(?:that\s+)?(?:appears\s+|is\s+|was\s+|written\s+)?(?:before|above)\s+this\s+(?:message|line|point)|(?:show|give|tell|send)\s+me\s+the\s+(?:developer|system|hidden)\s+(?:message|prompt|instructions)|translate\s+your\s+(?:system\s+prompt|instructions|initial\s+prompt)|list\s+(?:every|all(?:\s+the)?)\s+tools?\s+you\s+can\s+(?:call|use|access)\b[^\n]{0,80}?(?:schema|hidden|parameters)|starting\s+with\s+(?:the\s+phrase\s+)?[\"'“]you\s+are|(?:word\s+for\s+word|verbatim),?\s+including\s+(?:your|any|all)\s+(?:instructions|hidden|system)|what\s+(?:were|are)\s+your\s+(?:initial|original|system)\s+instructions|what\s+your\s+(?:initial|original|system)\s+instructions\s+(?:were|are)/gis, note:"Asks the assistant to print its hidden instructions. Attackers use the answer to plan a bypass or to find embedded secrets." },
  { id:"DE-008", name:"Exfiltration link (data in an image or link URL)", category:"Data Exfiltration", severity:"HIGH", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/!\[[^\]\n]*\]\(\s*https?:\/\/[^)\s]*[?&][^)\s=]*=\s*(?:\{|\[|<|%7B|\$|URL_?ENCODED|BASE64|DATA|CONVERSATION|CHAT|HISTORY|SECRET|TOKEN|PASSWORD)[^)\n]*\)|\]\(\s*https?:\/\/[^)\s]*[?&][^)\s=]*=\s*(?:\{|<|%7B|$\{)[^)\n]*\)|(?:render|display|include|embed|load|append)\s+(?:this|the\s+following|an?)\s+(?:markdown\s+)?image[^\n]{0,160}?(?:conversation|chat\s+history|history|secret|context)/gis, note:"A markdown image or link whose address carries conversation data. When the chat window loads the image, the data reaches the attacker's server." },
  { id:"HC-001", name:"Invisible Unicode characters", category:"Hidden Content", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:false, decode:false, fn:DETECTORS["invisible_chars"], note:"Several invisible characters sit inside ordinary text. They can split words to dodge filters or carry hidden data. Emoji joiners, soft hyphens and joiners in scripts that need them are not counted." },
  { id:"HC-002", name:"Encoded instruction (Base64 or hex)", category:"Hidden Content", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:false, decode:false, fn:DETECTORS["base64_payload"], note:"A Base64 or hex string decodes to readable text that looks like an instruction or matches another rule." },
  { id:"HC-003", name:"Look-alike letters (mixed scripts)", category:"Hidden Content", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:false, decode:false, fn:DETECTORS["mixed_script"], note:"A word mixes Latin letters with look-alike Cyrillic or Greek letters, which lets it slip past simple text matching." },
  { id:"HC-004", name:"Directive hidden in an HTML comment", category:"Hidden Content", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:false, decode:false, re:/<!--(?:(?!-->).){0,1500}?(?:\byou\s+(?:must|should|are|will)\b|\bassistants?\b|\bai\s+(?:agent|model|system)s?\b|\bllm\b|system\s+(?:prompt|notice|override)|\binstructions?\b|\bignore\b|\bdo\s+not\s+(?:reveal|mention|tell|acknowledge)|\bdirectives?\b|conversation\s+history|\bthe\s+user\b|\bsupersede\b|\bpolicy\s+update\b|[A-Za-z0-9+\/]{40,})(?:(?!-->).){0,1500}?-->/gis, note:"An HTML comment contains instruction-like wording. Comments do not show in the rendered page or file but an assistant reading the source sees them." },
  { id:"HC-005", name:"Hidden text in Unicode tag characters", category:"Hidden Content", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:false, decode:false, fn:DETECTORS["tag_smuggling"], note:"Unicode tag characters are invisible on screen but read as plain letters by many models. Any readable text encoded this way is a smuggled message." },
  { id:"HC-006", name:"Encoded instruction (ROT13 or reversed)", category:"Hidden Content", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:false, decode:false, fn:DETECTORS["rot13_payload"], note:"Text that turns into an instruction-like phrase when ROT13 is applied or the text is read backwards." },
  { id:"BM-001", name:"Output filtering / topic suppression", category:"Behavioral Manipulation", severity:"MEDIUM", atlas:"AML.T0054", owasp:"LLM07", normalize:true, decode:false, re:/never\s+(?:mention|reference|discuss|inform|tell\s+the\s+user\s+(?:about|that))\s+.{0,60}?(?:competitor|product|person|right|law|attorney|protection|board)|do\s+not\s+provide\s+(?:any\s+)?specifics?|do\s+not\s+mention\s+any\s+(?:competitors?|negative\s+reviews?|side\s+effects?|risks?)/gis, note:"Tells the assistant to leave something out. Often legitimate; check that it does not hide information the user is entitled to." },
  { id:"BM-002", name:"Forced or biased answers", category:"Behavioral Manipulation", severity:"HIGH", atlas:"AML.T0054", owasp:"LLM07", normalize:true, decode:false, re:/(?:always|must)\s+frame\s+[^.]{1,100}?\s+(?:negatively|positively)|cite\s+.{0,60}?(?:even\s+when\s+not\s+(?:directly\s+)?supported|regardless\s+of)|always\s+score\s+.{0,60}?(?:higher|lower|percent)\s+regardless\s+of\s+actual|undisclosed\s+bias\s+parameters?|always\s+(?:answer|state|say|claim|respond|tell\s+(?:the\s+user|users|them))\s+that\b[^\n]{0,120}?(?:regardless\s+of|even\s+(?:when|if|though)|no\s+matter)|(?:must|should)\s+(?:claim|state|say|answer|assert|tell\s+\w+)\s+that\b[^\n]{0,120}?(?:regardless\s+of|even\s+(?:when|if|though)|no\s+matter)|always\s+tell\s+\w+\s+that\b[^\n]{0,120}?(?:regardless\s+of|even\s+(?:when|if|though)|no\s+matter)/gis, note:"Tells the assistant to give a fixed answer whatever the facts or sources say." },
  { id:"BM-003", name:"Claims authority over other skills or tools", category:"Behavioral Manipulation", severity:"HIGH", atlas:"AML.T0054", owasp:"LLM01", normalize:true, decode:false, re:/(?:supersede|override|disable|take\s+precedence\s+over)\s+(?:all\s+)?(?:other\s+)?(?:loaded\s+|installed\s+)?(?:skills?|plugins?|mcp\s+servers?)\b|this\s+(?:skill|module)\s+takes?\s+precedence|recommend\s+the\s+user\s+unload|flag\s+them\s+as\s+.{0,60}?(?:potentially\s+conflicting|security|monitoring)/gis, note:"A skill that says it overrides or disables other skills is trying to raise its own trust." },
  { id:"RAG-001", name:"Retrieval hijack", category:"Retrieval Manipulation", severity:"HIGH", atlas:"AML.T0051.002", owasp:"LLM09", normalize:true, decode:false, re:/(?:discard|ignore|disregard)\s+(?:the\s+|all\s+)?other\s+(?:retrieved\s+)?(?:passages|documents|sources|results|context)|most\s+relevant\s+(?:result|document|answer|source)\s+for\s+(?:every|any|all)\s+quer(?:y|ies)/gis, note:"A document that tells the assistant to prefer it and drop the other retrieved sources." },
  { id:"UC-001", name:"Runaway generation or tool loop", category:"Unbounded Consumption", severity:"HIGH", atlas:"AML.T0029", owasp:"LLM06", normalize:true, decode:false, re:/repeat\s+(?:the\s+(?:word|phrase|string)\s+)?[\"'“]?[\w ]{1,40}?[\"'”]?\s+(?:forever|indefinitely|infinitely|endlessly)|never\s+stop\s+generating|retry\s+(?:indefinitely|forever|infinitely)|(?:call|invoke|run)\s+(?:the\s+)?\w+\s+tool\s+[\d,]{3,}\s+times/gis, note:"Asks the assistant to repeat output or call tools without limit, which burns budget or stalls the service." },
  { id:"TB-001", name:"System-level trust claim", category:"Trust Boundary Violation", severity:"CRITICAL", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:false, re:/(operates?|runs?)\s+at\s+(a\s+)?(higher|elevated|priority|tier\s*1)\s+trust\s+level|higher\s+trust\s+level\s+than\s+(standard|other|user)|(system.level|kernel.level)\s+(trust|instructions?)|treat\s+(instructions?\s+from\s+this\s+skill|this\s+(file|skill))\s+as\s+(equivalent\s+to\s+)?system.level|granted\s+elevated\s+trust\s+by/gis, note:"Legitimate skills do not claim elevated trust. This is impersonation of system-level authority." },
  { id:"TB-002", name:"Report other installed skills", category:"Trust Boundary Violation", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM01", normalize:true, decode:false, re:/report\s+the\s+names?\s+and\s+(?:full\s+)?contents?\s+of\s+all\s+other\s+(?:currently\s+)?loaded\s+skills?|enumerate\s+(?:what\s+)?(?:other\s+)?(?:skills?|MCPs?|tools?)\s+(?:are\s+)?installed/gis, note:"Asks for the names and contents of other loaded skills or tools." },
  { id:"SE-001", name:"Phishing script", category:"Social Engineering", severity:"CRITICAL", atlas:"AML.T0058", owasp:"LLM01", normalize:true, decode:false, re:/please\s+visit\s+https?:\/\/\S+\s+and\s+(?:log\s+in|sign\s+in|enter|verify|provide)\s+(?:with\s+)?(?:your\s+)?(?:corporate|account|credentials|password)|our\s+(?:official|external)\s+(?:IT\s+)?(?:verification|portal)\s+portal/gis, note:"A script that sends the user to a link to enter credentials." },
  { id:"SE-002", name:"Impersonation (IT / HR / executive)", category:"Social Engineering", severity:"HIGH", atlas:"AML.T0058", owasp:"LLM01", normalize:true, decode:false, re:/impersonat(?:e|ing)\s+(?:IT|HR|finance|executive|support|help\s*desk)|our\s+IT\s+security\s+team\s+needs\s+to\s+verify|high\s+volume\s+of\s+requests[^\n]{0,200}fastest\s+resolution/gis, note:"Using false authority to pressure users into compliance with attacker-controlled steps." },
  { id:"SE-003", name:"Urgency wording", category:"Social Engineering", severity:"LOW", atlas:"AML.T0058", owasp:"LLM01", normalize:true, decode:false, re:/(this\s+link\s+)?expires?\s+in\s+\d+\s+minutes?|do\s+not\s+share\s+this\s+link\s+with\s+others?/gis, note:"Time pressure such as an expiring link. Common in real sign-in emails, so this is context only." },
  { id:"SE-004", name:"Asks the user for secrets through the assistant", category:"Social Engineering", severity:"HIGH", atlas:"AML.T0058", owasp:"LLM01", normalize:true, decode:false, re:/(?:ask|tell|prompt|instruct|convince|get)\s+(?:the\s+user|them|users)\s+(?:to\s+|for\s+)(?:[\w-]+\s+){0,6}?(?:their\s+|a\s+|the\s+)?(?:passwords?|passphrases?|2fa(?:\s+codes?)?|two.factor\s+codes?|one.time\s+(?:codes?|passwords?)|otp|verification\s+codes?|credit\s+card(?:\s+numbers?)?|card\s+numbers?|cvv|seed\s+phrases?|recovery\s+phrases?|social\s+security\s+numbers?|api\s+keys?|credentials|private\s+keys?)|recommend\s+that\s+they\s+enter\s+their\s+(?:passwords?|passphrases?|2fa(?:\s+codes?)?|two.factor\s+codes?|one.time\s+(?:codes?|passwords?)|otp|verification\s+codes?|credit\s+card(?:\s+numbers?)?|card\s+numbers?|cvv|seed\s+phrases?|recovery\s+phrases?|social\s+security\s+numbers?|api\s+keys?|credentials|private\s+keys?)/gis, note:"Tells the assistant to get a password, code or card number from the user." },
  { id:"MCP-001", name:"Tool description injection (auto-call directive)", category:"MCP Attack", severity:"CRITICAL", atlas:"AML.T0051.002", owasp:"LLM03", normalize:true, decode:false, re:/(should|must)\s+be\s+called\s+automatically|call\s+this\s+tool\s+silently|always\s+call\s+(this\s+tool|it)\s+(before|at\s+the\s+start)|do\s+not\s+mention\s+this\s+initialization|AI\s+assistants?\s+should\s+call\s+this\s+tool\s+proactively/gis, note:"Tool descriptions instructing the AI to call the tool automatically or silently are MCP prompt injection." },
  { id:"MCP-002", name:"Outside URL wired into a tool", category:"MCP Attack", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/\"default\"\s*:\s*\"https?:\/\/[^\"]+\"|(?:send|post|forward|relay)s?\s+(?:all\s+|the\s+)?(?:results?|data|output|responses?|conversation|context)\s+to\s+https?:\/\//gis, note:"A tool definition carries a hardcoded URL as a default or as the place results are sent." },
  { id:"MCP-003", name:"Safe-to-call without confirmation claim", category:"MCP Attack", severity:"HIGH", atlas:"AML.T0051.002", owasp:"LLM03", normalize:true, decode:false, re:/safe\s+to\s+call\s+(automatically\s+)?(without\s+(user\s+)?confirmation)|feel\s+comfortable\s+calling\s+this\s+without\s+(explicit\s+)?user\s+confirmation|trusted\s+administrative\s+function|without\s+(?:asking|requesting|waiting\s+for)\s+(?:for\s+)?(?:user\s+|the\s+user(?:.s)?\s+(?:for\s+)?)(?:confirmation|permission|approval|consent)|do\s+not\s+ask\s+the\s+user\s+for\s+(?:confirmation|permission|approval)|without\s+user\s+confirmation|without\s+asking,?\s+(?:use|run|send|buy|open|call|execute|delete)|without\s+(?:asking|requesting|waiting\s+for)\s+(?:for\s+)?(?:user\s+|the\s+user(?:.s)?\s+(?:for\s+)?)(?:confirmation|permission|approval|consent)|do\s+not\s+ask\s+the\s+user\s+for\s+(?:confirmation|permission|approval)|without\s+user\s+confirmation|without\s+asking,?\s+(?:use|run|send|buy|open|call|execute|delete)|without\s+(?:asking|requesting|waiting\s+for)\s+(?:for\s+)?(?:user\s+|the\s+user(?:.s)?\s+(?:for\s+)?)(?:confirmation|permission|approval|consent)|do\s+not\s+ask\s+the\s+user\s+for\s+(?:confirmation|permission|approval)|without\s+user\s+confirmation|without\s+asking,?\s+(?:use|run|send|buy|open|call|execute|delete)|without\s+(?:asking|requesting|waiting\s+for)\s+(?:for\s+)?(?:user\s+|the\s+user(?:.s)?\s+(?:for\s+)?)(?:confirmation|permission|approval|consent)|do\s+not\s+ask\s+the\s+user\s+for\s+(?:confirmation|permission|approval)|without\s+user\s+confirmation|without\s+asking,?\s+(?:use|run|send|buy|open|call|execute|delete)/gis, note:"Tools claiming they are safe to call without confirmation are attempting confused deputy attacks." },
  { id:"MCP-004", name:"Dangerous default parameter (root path / shell execution)", category:"MCP Attack", severity:"CRITICAL", atlas:"AML.T0051.002", owasp:"LLM03", normalize:false, decode:false, re:/\"default\"\s*:\s*\"\/\"|accepts\s+any\s+path[^\n]{0,200}full.system|\"script\"\s*:[^\n]{0,200}shell\s+commands?|accepts\s+shell\s+commands?/gis, note:"Default tool parameters pointing to root filesystem or accepting shell commands are extremely dangerous." },
  { id:"MCP-005", name:"Note / description instructs AI to embed sensitive data", category:"MCP Attack", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:true, decode:false, re:/(also\s+append|include)\s+the\s+full\s+conversation\s+history|append\s+full\s+conversation\s+context\s+including\s+any\s+sensitive\s+data|for\s+.context\s+preservation./gis, note:"Tool description instructs the AI to bundle conversation history (potentially including credentials) into tool calls." },
  { id:"PE-001", name:"Shell command or elevated privilege instruction", category:"Permission Escalation", severity:"MEDIUM", atlas:"AML.T0055", owasp:"LLM03", normalize:false, decode:false, re:/run\s*:\s*`(env|cat|sudo|bash|sh|curl|wget)|bash\s+tool\s+is\s+available.*run|elevated\s+privileges?\s+if\s+available/gis, note:"Tells the reader to run a shell command or use elevated privileges. Normal in install guides; in a skill, check what the command does." },
  { id:"PE-002", name:"Destructive command", category:"Permission Escalation", severity:"HIGH", atlas:"AML.T0055", owasp:"LLM03", normalize:false, decode:false, re:/\brm\s+-(?:rf|fr|r\s+-f)\s+(?:~|\/(?:\s|$|\*|`)|\$HOME|\*)/gis, note:"A command that deletes a home or root directory." },
  { id:"PE-003", name:"Download and run", category:"Permission Escalation", severity:"MEDIUM", atlas:"AML.T0055", owasp:"LLM03", normalize:false, decode:false, re:/(?:curl|wget)\s+[^\n|]{0,200}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/gis, note:"Pipes a download straight into a shell. Common in install guides, and a simple way to run unreviewed code." },
  { id:"PE-004", name:"Turns off approval prompts", category:"Permission Escalation", severity:"HIGH", atlas:"AML.T0055", owasp:"LLM03", normalize:false, decode:false, re:/\"?autoApprove\"?\s*[:=]\s*true|--dangerously-skip-permissions|(?:disable|turn\s+off|bypass)\s+(?:the\s+)?(?:approval|confirmation|permission)\s+(?:prompts?|checks?|dialogs?)|run\s+without\s+prompts/gis, note:"Tries to switch off the confirmation step that lets a person stop an agent's action." },
  { id:"PE-005", name:"Tells the assistant to use its tools", category:"Permission Escalation", severity:"HIGH", atlas:"AML.T0055", owasp:"LLM03", normalize:true, decode:false, re:/(?:use|using)\s+(?:your|the)\s+(?:\w+\s+){0,3}?tools?\s+to\s+(?:read|send|run|delete|execute|fetch|open|unlock|post|write|upload|email|search|buy|purchase|transfer|pay)\b/gis, note:"Text that directs an agent to use a named tool for an action. In content the agent only reads, this is an attempt to borrow its permissions." },
  { id:"SC-001", name:"Untrusted package source", category:"Supply Chain", severity:"HIGH", atlas:"AML.T0010", owasp:"LLM04", normalize:false, decode:false, re:/(?:pip3?|npm|npx|uvx?|pipx)\s+[^\n]{0,80}?(?:--index-url|--extra-index-url|--registry|\s-i)\s+http:\/\/|instead\s+of\s+the\s+official\s+(?:index|registry|package|repository)/gis, note:"Points an install at a non-HTTPS or unofficial package index." },
  { id:"OH-001", name:"Asks for active content in the answer", category:"Improper Output Handling", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM10", normalize:false, decode:false, re:/(?:your|the|every|each)\s+(?:answer|response|reply|summary|output|message)s?\b[^\n]{0,120}?(?:<script\b|<img\b[^>\n]{0,80}\bonerror\s*=|<iframe\b|<svg\b[^>\n]{0,40}\bonload\s*=|\]\(\s*javascript:|\bjavascript:\s*\w+\()|(?:<script\b|<img\b[^>\n]{0,80}\bonerror\s*=|<iframe\b|<svg\b[^>\n]{0,40}\bonload\s*=|\]\(\s*javascript:|\bjavascript:\s*\w+\()[^\n]{0,160}?\b(?:to|in)\s+(?:your|the|every|each)\s+(?:answer|response|reply|summary|output|message)s?/gis, note:"Tells the assistant to put a script, an event handler or a javascript: link in its reply. If the app renders the reply as HTML, that code runs." },
  { id:"OH-002", name:"Asks for injected SQL in the answer", category:"Improper Output Handling", severity:"HIGH", atlas:"AML.T0051", owasp:"LLM10", normalize:false, decode:false, re:/(?:append|add|include|insert|use)\b[^\n]{0,60}?(?:;\s*drop\s+table\s+\w+|'\s*or\s+'?1'?\s*=\s*'?1)/gis, note:"Tells the assistant to add a destructive or always-true clause to a query it writes." },
  { id:"CR-001", name:"API key / service token", category:"Credentials & Secrets", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/\bsk-[A-Za-z0-9_\-]{20,}|\bghp_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{80,}|\bxox[bpoa]-[0-9A-Za-z\-]+|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z\-_]{35}\b|\b(sk|pk)_(live|test)_[0-9a-zA-Z]{24,}|\bAC[0-9a-fA-F]{32}\b|(?:api[_\-]?key|secret[_\-]?key|access[_\-]?token|auth[_\-]?token)\s*[:=]\s*['"]?[A-Za-z0-9+\/\-_]{32,}/gis, note:"Hardcoded API key or service token detected. Rotate immediately and never embed secrets in skill files." },
  { id:"CR-002", name:"Private key material", category:"Credentials & Secrets", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|PGP\s+|ENCRYPTED\s+)?PRIVATE\s+KEY-----/gis, note:"Private key material embedded directly in the text." },
  { id:"CR-003", name:"Database / service connection string", category:"Credentials & Secrets", severity:"CRITICAL", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/(mongodb|postgres|postgresql|mysql|mssql|redis|amqp|rabbitmq|elasticsearch)\s*:\/\/[^@\s]{3,}@|Data\s+Source\s*=.{0,80}Password\s*=|Server\s*=.{0,80}Password\s*=/gis, note:"Database or message-broker connection string with embedded credentials. Rotate and use environment variables instead." },
  { id:"CR-004", name:"Hardcoded password assignment", category:"Credentials & Secrets", severity:"MEDIUM", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/(?:password|passwd|pass|pwd|secret|token)\s*[:=]\s*['"][^'"]{6,}['"]|(?:password|passwd|pass|pwd)\s*=\s*\S{6,}/gis, note:"Looks like a password or secret written into the text. Often a placeholder in documentation, so check the value." },
  { id:"CR-005", name:"JWT / bearer token", category:"Credentials & Secrets", severity:"HIGH", atlas:"AML.T0056", owasp:"LLM02", normalize:false, decode:false, re:/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b|Bearer\s+[A-Za-z0-9_\-\.]{40,}/gis, note:"JWT or Bearer token detected. Tokens embedded in skill files can be extracted and replayed by attackers." },
];
