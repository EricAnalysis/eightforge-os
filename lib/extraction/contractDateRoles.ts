// Contract date roles (project truth review ENG-1, 2026-12-04).
//
// Keep written contract dates with the role supported by their source context.
// Bid, letting, award, amendment and completion dates are observations.
// A record can carry conflicting or conditional dates without resolving a
// scalar date field. The observation objects are skipped by scalar fact
// normalization.

export type ContractDateRole =
  | 'executed'
  | 'agreement'
  | 'effective'
  | 'notice_to_proceed'
  | 'contract_time_start'
  | 'expiration'
  | 'scheduled_completion'
  | 'letting'
  | 'bid'
  | 'award'
  | 'amendment';

/** The roles that may fill a typed contract date field. */
export const CONTRACT_DATE_FIELD_ROLE = {
  contract_date: 'executed',
  effective_date: 'effective',
  expiration_date: 'expiration',
} as const satisfies Record<string, ContractDateRole>;

export type ContractDateQualifier = 'subject_to_extension' | 'conditional_on_approval';

export type ContractDateRoleHit = {
  role: ContractDateRole;
  /** The date exactly as written (trimmed). */
  value: string;
  /** YYYY-MM-DD when the written date is a real calendar date. */
  iso: string | null;
  /** The label that established the role, as written. */
  label: string;
  qualifier: ContractDateQualifier | null;
  matchStart: number;
  matchEnd: number;
  capStart: number;
  capEnd: number;
};

export type ContractTermObservation = {
  kind: 'duration' | 'renewal' | 'conditional_effectiveness';
  /** The source sentence (whitespace collapsed, at most 300 characters). */
  text: string;
  amount: number | null;
  unit: 'day' | 'month' | 'year' | null;
  /** What the duration runs from, when the sentence says so. */
  anchor: 'execution' | 'effective_date' | 'notice_to_proceed' | 'award' | null;
  start: number;
  end: number;
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;
const MONTH_ALT = MONTH_NAMES.join('|');

// A written date. Numeric dates need a 2- or 4-digit year (a statute citation
// such as "12-3-309" is not a date); the capture is always a real calendar date.
const CONTRACT_WRITTEN_DATE_PATTERN =
  `(?:\\d{4}-\\d{2}-\\d{2}(?![\\d\\-/])|\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-](?:\\d{4}|\\d{2})(?![\\d\\-\\/])`
  + `|(?:${MONTH_ALT})\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}`
  + `|\\d{1,2}(?:st|nd|rd|th)?\\s+day\\s+of\\s+(?:${MONTH_ALT}),?\\s+\\d{4})`;

// Small connective words allowed between a label and its date.
const LINK = `(?:[^0-9A-Za-z\n.!?;]{0,30}(?:(?:on|this|the|as\\s+of|is|was|of)\\b[^0-9A-Za-z]{0,6}){0,3})`;

type RoleRule = { role: ContractDateRole; label: string; suffix?: string };

// Order matters only for overlapping labels at the same position: the more
// specific role is listed first.
const ROLE_RULES: readonly RoleRule[] = [
  { role: 'executed', label: String.raw`(?:contractor|owner|authorized)[ \t]{1,12}signature(?:[ \t]{0,12}[\n:|][ \t]{0,12}|[ \t]{1,12})[^\n.!?]{0,100}?\bdate` },
  { role: 'letting', label: String.raw`letting(?:\s+date)?|bid\s+opening(?:\s+date)?|date\s+of\s+(?:bid\s+)?opening|bids?\s+(?:will|shall)\s+be\s+(?:received|opened)(?:\s+(?:until|on))?` },
  { role: 'bid', label: String.raw`(?:bid|bidding)\s+(?:date|deadline|due)|bids?\s+due` },
  { role: 'award', label: String.raw`date\s+of\s+award|award\s+date|awarded(?:\s+on)?|authoriz(?:ed|ation)\s+to\s+award(?:\s+on)?` },
  { role: 'amendment', label: String.raw`amendment\s+date|modification\s+date|(?:last\s+)?(?:modified|revised|amended)(?:\s+on)?|rev\.` },
  { role: 'notice_to_proceed', label: String.raw`notice\s+to\s+proceed(?:\s+date)?(?:\s+(?:issued|dated|effective))?|NTP\s+date` },
  { role: 'contract_time_start', label: String.raw`(?:contract\s+)?date\s+of\s+availability(?:\s+for\s+(?:this|the)\s+contract)?|contract\s+time\s+(?:shall\s+)?(?:begins?|commences?|starts?)|beginning\s+of\s+contract\s+time|commencement\s+date|date\s+of\s+commencement|(?:work|services)\s+(?:shall|will)\s+(?:begin|commence|start)` },
  { role: 'scheduled_completion', label: String.raw`(?:final\s+|substantial\s+)?completion\s+date(?:\s+for\s+(?:this|the)\s+contract)?|contract\s+time\s+(?:shall\s+)?(?:ends?|expires?)|(?:shall|must)\s+be\s+completed\s+(?:on\s+or\s+before|by|no\s+later\s+than)` },
  { role: 'effective', label: String.raw`effective\s+date(?:\s+of\s+(?:this|the)\s+(?:agreement|contract))?(?:\s+shall\s+be|\s*:)?|effective\s+(?:as\s+of|on)|(?:shall\s+)?become\s+effective(?:\s+(?:on|as\s+of))?|effective` },
  { role: 'expiration', label: String.raw`expiration\s+date|expir(?:es|e)\s+on|(?:term|contract|agreement)\s+(?:shall\s+)?(?:ends?|terminates?|expires?)(?:\s+on)?|termination\s+date|(?:this\s+)?(?:contract|agreement|term)\s+(?:shall\s+)?(?:remain\s+in\s+effect|continue)\s+(?:through|until)` },
  { role: 'executed', label: String.raw`execution\s+date|(?:(?:(?:this|the)\s+)?(?:contract|agreement)\s+(?:was\s+|is\s+)?)?executed(?:\s+(?:on|this|as\s+of))?|dated\s+this` },
  { role: 'executed', label: String.raw`last\s+below\s+written[\s\S]{0,150}?[.!?;\n|]\s*date` },
  { role: 'executed', label: String.raw`on[ \t]{1,12}this`, suffix: String.raw`(?=[ \t,]{1,24}and[ \t]{1,12}is[ \t]{1,12}executed\b)` },
  { role: 'agreement', label: String.raw`contract\s+date|agreement\s+date|date\s+of\s+(?:this\s+)?(?:agreement|contract)|(?:made\s+and\s+)?entered\s+into(?:\s+(?:on|as\s+of|this))?|(?:this\s+)?(?:agreement|contract)\s+(?:is\s+)?(?:made|dated)(?:\s+(?:on|as\s+of|this))?` },
];

// Reference language disqualifies locally ambiguous date labels.
const REFERENCE_CONTEXT_RE = new RegExp(String.raw`\b(?:declar(?:ed|ation|ing)|proclamation|executive\s+order|state\s+of\s+emergency|presidential|governor|emergency\s+(?:declaration|order)|DR-\d{3,5}|statute|public\s+law|U\.?\s?S\.?\s?C|T\.?\s?C\.?\s?A|C\.?F\.?R|code\s+of\s+federal|ordinance\s+no|resolution\s+no)\b|§`, 'i');
const NON_CONTRACT_DATE_CONTEXT_RE = /\b(?:policy|certificate\s+of\s+liability|subscribed\s+and\s+sworn|notary|acknowledgment|wage\s+(?:rates?|determination)|prevailing\s+wages?)\b/i;
const EXTENSION_QUALIFIER_RE = /\b(?:subject\s+to\s+(?:an?\s+)?(?:approved\s+)?extension|unless\s+(?:otherwise\s+)?extended|as\s+(?:may\s+be\s+)?extended|extension\s+of\s+(?:contract\s+)?time|108\.06)\b/i;
const APPROVAL_QUALIFIER_RE = /\b(?:upon\s+(?:all\s+)?(?:necessary|required)\s+approvals?|upon\s+approval|subject\s+to\s+(?:the\s+)?approval|when\s+(?:fully\s+)?approved)\b/i;

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, eighteen: 18, twenty: 20, thirty: 30, 'forty-five': 45,
  sixty: 60, ninety: 90, 'one hundred twenty': 120, 'one hundred eighty': 180,
};
const NUMBER_ALT = Object.keys(NUMBER_WORDS).sort((a, b) => b.length - a.length).join('|');
const DURATION_RE = new RegExp(
  String.raw`\b(\d{1,3}|${NUMBER_ALT})(?:\s*\((\d{1,3})\))?\s+(?:calendar\s+|consecutive\s+|working\s+)?(day|month|year)s?\b`,
  'gi',
);
const TERM_CONTEXT_RE = /\b(?:term|duration|contract\s+time|period\s+of\s+performance|in\s+effect|remain\s+in\s+(?:full\s+)?force|shall\s+(?:extend|continue|run))\b/i;
const RENEWAL_CONTEXT_RE = /\b(?:renew(?:able|al|als|ed|s)?|option\s+to\s+(?:extend|renew)|extension\s+option|additional\s+(?:term|period))\b/i;

function calendarIso(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

/** YYYY-MM-DD for a written date, or null when it is not a real calendar date. */
export function writtenDateToIso(raw: string): string | null {
  const value = raw.replace(/\s+/g, ' ').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (iso) return calendarIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const numeric = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})$/.exec(value);
  if (numeric) {
    const yy = numeric[3].length === 2 ? 2000 + Number(numeric[3]) : Number(numeric[3]);
    return calendarIso(yy, Number(numeric[1]), Number(numeric[2]));
  }
  const named = new RegExp(`^(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})$`, 'i').exec(value);
  if (named) {
    const month = MONTH_NAMES.findIndex((m) => m.toLowerCase() === named[1].toLowerCase()) + 1;
    return calendarIso(Number(named[3]), month, Number(named[2]));
  }
  const ordinal = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+day\\s+of\\s+(${MONTH_ALT}),?\\s+(\\d{4})$`, 'i').exec(value);
  if (ordinal) {
    const month = MONTH_NAMES.findIndex((m) => m.toLowerCase() === ordinal[2].toLowerCase()) + 1;
    return calendarIso(Number(ordinal[3]), month, Number(ordinal[1]));
  }
  return null;
}

/** The sentence around [start, end): back to the previous terminator, forward to the next. */
function sentenceBounds(text: string, start: number, end: number): [number, number] {
  let s = start;
  const floor = Math.max(0, start - 300);
  while (s > floor) {
    const ch = text[s - 1];
    if (ch === '\n' || ch === ';' || (ch === '.' && /\s/.test(text[s] ?? ' ') && !/\b(?:Inc|Co|Corp|Ltd|No|St|Mr|Ms|Dr|Jr|Sr|U\.S|Sec)$/i.test(text.slice(Math.max(floor, s - 6), s - 1)))) break;
    s -= 1;
  }
  let e = end;
  const ceiling = Math.min(text.length, end + 300);
  while (e < ceiling) {
    const ch = text[e];
    if (ch === '\n' || ch === ';' || (ch === '.' && /\s/.test(text[e + 1] ?? ' ') && !/\b(?:Inc|Co|Corp|Ltd|No|St|Mr|Ms|Dr|Jr|Sr|U\.S|Sec)$/i.test(text.slice(Math.max(start, e - 5), e)))) break;
    e += 1;
  }
  return [s, e];
}

function buildRoleRegex(rule: RoleRule): RegExp {
  return new RegExp(`\\b(?:${rule.label})${LINK}(${CONTRACT_WRITTEN_DATE_PATTERN})${rule.suffix ?? ''}`, 'gid');
}

const ALTERNATIVE_DATE_RE = new RegExp(`^\\s*(?:,\\s*)?(?:or|and|/)\\s*(${CONTRACT_WRITTEN_DATE_PATTERN})`, 'id');
const ROLE_REGEXES: ReadonlyArray<{ rule: RoleRule; re: RegExp }> = ROLE_RULES.map((rule) => ({ rule, re: buildRoleRegex(rule) }));

/**
 * Every role-labeled date in the text, in document order. A date carries the
 * role of the label immediately before it. Retain an invalid calendar date
 * as an unresolved observation. When two labels identify the same written
 * date, the more specific rule wins.
 */
export function findContractDateRoles(text: string): ContractDateRoleHit[] {
  if (!text) return [];
  const byCapture = new Map<number, ContractDateRoleHit>();
  for (const { rule, re } of ROLE_REGEXES) {
    re.lastIndex = 0;
    let m: (RegExpExecArray & { indices?: Array<[number, number] | undefined> }) | null;
    while ((m = re.exec(text) as typeof m) !== null) {
      const range = m.indices?.[1];
      const raw = m[1];
      if (!range || !raw) continue;
      const value = raw.trim();
      const capStart = range[0] + (raw.length - raw.trimStart().length);
      const capEnd = capStart + value.length;
      if (byCapture.has(capStart)) continue;
      const iso = writtenDateToIso(value);
      const [ss, se] = sentenceBounds(text, m.index, capEnd);
      const sentence = text.slice(ss, se);
      const preceding = text.slice(ss, m.index);
      const localClause = preceding.split(/\b(?:and|while|whereas)\b/i).at(-1) ?? '';
      if (NON_CONTRACT_DATE_CONTEXT_RE.test(localClause)) continue;
      const labelMatch = new RegExp(`^(?:${rule.label})`, 'i').exec(text.slice(m.index));
      const genericLabel = /^(?:effective(?:\s+on|\s+as\s+of)?|dated\s+this|executed(?:\s+on|\s+this)?|(?:made\s+and\s+)?entered\s+into(?:\s+this)?)$/i.test(labelMatch?.[0] ?? '');
      if (genericLabel && (REFERENCE_CONTEXT_RE.test(localClause) || NON_CONTRACT_DATE_CONTEXT_RE.test(sentence))) continue;
      const furtherRole = text.slice(capEnd, se).search(/\b(?:effective(?:\s+date)?|executed|agreement\s+date|contract\s+date|completion\s+date|expiration\s+date|expires?|notice\s+to\s+proceed)\b/i);
      const qualifierText = text.slice(capEnd, furtherRole === -1 ? se : capEnd + furtherRole);
      const qualifier: ContractDateQualifier | null =
        (rule.role === 'expiration' || rule.role === 'scheduled_completion') && EXTENSION_QUALIFIER_RE.test(qualifierText)
          ? 'subject_to_extension'
          : (rule.role === 'effective' || rule.role === 'executed' || rule.role === 'agreement') && APPROVAL_QUALIFIER_RE.test(qualifierText)
            ? 'conditional_on_approval'
            : null;
      byCapture.set(capStart, {
        role: rule.role,
        value,
        iso,
        label: (labelMatch?.[0] ?? '').replace(/\s+/g, ' ').trim(),
        qualifier,
        matchStart: m.index,
        matchEnd: m.index + m[0].length,
        capStart,
        capEnd,
      });
      const alternative = ALTERNATIVE_DATE_RE.exec(text.slice(capEnd, se));
      const second = alternative?.indices?.[1];
      if (alternative && second && !byCapture.has(capEnd + second[0])) {
        byCapture.set(capEnd + second[0], {
          role: rule.role,
          value: alternative[1],
          iso: writtenDateToIso(alternative[1]),
          label: (labelMatch?.[0] ?? '').replace(/\s+/g, ' ').trim(),
          qualifier,
          matchStart: m.index,
          matchEnd: capEnd + second[1],
          capStart: capEnd + second[0],
          capEnd: capEnd + second[1],
        });
      }
    }
  }
  return [...byCapture.values()].sort((a, b) => a.capStart - b.capStart);
}

const TERM_RANGE_RE = new RegExp(
  `\\b(?:term(?:\\s+of\\s+(?:this|the)\\s+(?:contract|agreement))?|(?:this|the)\\s+(?:contract|agreement))\\s+`
  + `(?:(?:shall\\s+)?(?:be|run|remain\\s+in\\s+effect)\\s+)?(?:from|beginning|effective\\s+from|between)\\s+`
  + `(?:(?:the\\s+)?date\\s+of\\s+(?:the\\s+)?)?(${CONTRACT_WRITTEN_DATE_PATTERN})\\s*,?\\s*`
  + `(?:to|through|thru|until|and)\\s+(${CONTRACT_WRITTEN_DATE_PATTERN})`,
  'gi',
);

export function readExplicitContractTermRanges(text: string): { start: string; end: string }[] {
  const ranges = new Map<string, { start: string; end: string }>();
  for (const match of text.matchAll(TERM_RANGE_RE)) {
    const start = writtenDateToIso(match[1]);
    const end = writtenDateToIso(match[2]);
    if (start && end && start <= end) ranges.set(`${start}/${end}`, { start, end });
  }
  return [...ranges.values()];
}

/** Whether the contract extraction has already evaluated its date roles. */
export function hasContractDateResolution(
  typed: Record<string, unknown>,
  structured: Record<string, unknown>,
): boolean {
  return Array.isArray(typed.date_roles)
    || (Object.hasOwn(structured, 'effective_date') && Object.hasOwn(structured, 'executed_date'));
}

/**
 * Resolve a role only when its observations agree. Retain conflicts and
 * conditional dates as observations for review.
 */
export function resolveContractDateFields(text: string): {
  contract_date: ContractDateRoleHit | null;
  effective_date: ContractDateRoleHit | null;
  expiration_date: ContractDateRoleHit | null;
  roles: ContractDateRoleHit[];
} {
  const roles = findContractDateRoles(text);
  const unique = (role: ContractDateRole) => {
    const hits = roles.filter((hit) => hit.role === role);
    const first = hits[0];
    return first?.iso && hits.every((hit) => hit.iso === first.iso && hit.qualifier !== 'conditional_on_approval')
      ? first
      : null;
  };
  const expiration = unique(CONTRACT_DATE_FIELD_ROLE.expiration_date);
  const disagreesWithTerm = expiration && readExplicitContractTermRanges(text).some((range) => range.end !== expiration.iso);
  return {
    contract_date: roles.some((hit) => hit.role === 'executed') ? unique('executed') : unique('agreement'),
    effective_date: unique(CONTRACT_DATE_FIELD_ROLE.effective_date),
    expiration_date: disagreesWithTerm ? null : expiration,
    roles,
  };
}

function anchorOf(sentence: string): ContractTermObservation['anchor'] {
  if (/\bnotice\s+to\s+proceed\b|\bNTP\b/i.test(sentence)) return 'notice_to_proceed';
  if (/\beffective\s+date\b/i.test(sentence)) return 'effective_date';
  if (/\b(?:full(?:y)?\s+)?execut(?:ion|ed)\b/i.test(sentence)) return 'execution';
  if (/\baward\b/i.test(sentence)) return 'award';
  return null;
}

/**
 * Source-backed term statements: a duration, a renewal option, or an
 * effectiveness that waits on approvals. Recorded as written; no end date is
 * derived from them (the start event, extensions and early termination need
 * their own evidence).
 */
export function findContractTermObservations(text: string, max = 8): ContractTermObservation[] {
  if (!text) return [];
  const out: ContractTermObservation[] = [];
  const seen = new Set<number>();
  DURATION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DURATION_RE.exec(text)) !== null && out.length < max) {
    const [sentenceStart, sentenceEnd] = sentenceBounds(text, m.index, m.index + m[0].length);
    const renewalBoundary = /(?:,\s*(?:(?:and|with|subject\s+to)\s+)?|\s+(?:and|with|subject\s+to)\s+)(?=(?:an?\s+)?(?:renewable\b|(?:\w+\s+){0,4}(?:renewals?|option\s+to\s+(?:extend|renew))\b))/gi;
    let ss = sentenceStart;
    let se = sentenceEnd;
    for (const divider of text.slice(sentenceStart, sentenceEnd).matchAll(renewalBoundary)) {
      const boundary = sentenceStart + divider.index;
      if (boundary <= m.index) {
        // Keep the first cue in the renewal phrase. A later whitespace
        // match might otherwise split off "renewal" itself.
        ss = ss === sentenceStart ? boundary : ss;
      } else {
        se = boundary;
        break;
      }
    }
    if (seen.has(ss)) continue;
    const sentence = text.slice(ss, se);
    if (REFERENCE_CONTEXT_RE.test(sentence)) continue;
    const renewal = RENEWAL_CONTEXT_RE.test(sentence);
    if (!renewal && !TERM_CONTEXT_RE.test(sentence)) continue;
    // Payment or notice periods are not contract terms.
    if (/\b(?:invoice|payment|paid|notice\s+(?:of|to)\s+(?:termination|the\s+other)|written\s+notice|prompt\s+pay)\b/i.test(sentence) && !/\bterm\b/i.test(sentence)) continue;
    seen.add(ss);
    const numeral = m[2] ?? m[1];
    const amount = /^\d+$/.test(numeral) ? Number(numeral) : NUMBER_WORDS[numeral.toLowerCase()] ?? null;
    out.push({
      kind: renewal ? 'renewal' : 'duration',
      text: sentence.replace(/\s+/g, ' ').trim().slice(0, 300),
      amount,
      unit: m[3].toLowerCase() as 'day' | 'month' | 'year',
      anchor: anchorOf(sentence),
      start: ss,
      end: se,
    });
  }
  const approvalRe = new RegExp(`\\b(?:effective|become\\s+effective|in\\s+effect)\\b[^.;]{0,120}?${APPROVAL_QUALIFIER_RE.source}`, 'gi');
  let a: RegExpExecArray | null;
  while ((a = approvalRe.exec(text)) !== null && out.length < max) {
    const [ss, se] = sentenceBounds(text, a.index, a.index + a[0].length);
    if (seen.has(ss)) continue;
    seen.add(ss);
    out.push({
      kind: 'conditional_effectiveness',
      text: text.slice(ss, se).replace(/\s+/g, ' ').trim().slice(0, 300),
      amount: null,
      unit: null,
      anchor: null,
      start: ss,
      end: se,
    });
  }
  return out.sort((x, y) => x.start - y.start);
}

/** The serializable observation stored with the typed contract fields. */
export type StoredContractDateRole = Readonly<{
  role: ContractDateRole;
  value: string;
  iso: string | null;
  label: string;
  qualifier: ContractDateQualifier | null;
}>;

export function storedDateRoles(hits: readonly ContractDateRoleHit[], max = 20): StoredContractDateRole[] {
  return hits.slice(0, max).map(({ role, value, iso, label, qualifier }) => ({ role, value, iso, label, qualifier }));
}

export type StoredContractTermObservation = Readonly<Omit<ContractTermObservation, 'start' | 'end'>>;

export function storedTermObservations(terms: readonly ContractTermObservation[]): StoredContractTermObservation[] {
  return terms.map(({ kind, text, amount, unit, anchor }) => ({ kind, text, amount, unit, anchor }));
}
