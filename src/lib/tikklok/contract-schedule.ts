/**
 * Leest de uurregeling uit de contracttekst, maar alleen in een vaste vorm: "Ma-wo 8h-16h. Do-vr. 8h-14h15",
 * eventueel met een tweede blok ("8u-12u en 13u-17u") of een pauze in minuten ("30 min pauze").
 * Wat hier niet letterlijk in past, is onleesbaar; er wordt nooit een dag, uur of pauze verondersteld.
 */
const DAY_NAMES = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"];
const DAY_SHORT = DAY_NAMES.map((d) => d.slice(0, 2));

export type ParsedSchedule =
  | { kind: "empty" }
  | { kind: "unreadable" }
  /** Minuten van maandag tot zondag; een dag die niet vermeld staat, is 0. Alleen bruikbaar als `total` de weekuren zijn. */
  | { kind: "ok"; minutes: number[]; total: number };

type Token = { t: "day" | "time" | "break"; v: number } | { t: "to" | "and" | "comma" | "stop" | "free" };
const PATTERNS: [RegExp, (m: RegExpExecArray) => Token | null][] = [
  [/[ \t()]+/y, () => null],
  [new RegExp(`(${DAY_NAMES.join("|")}|${DAY_SHORT.join("|")})(?![a-z])\\.?:?`, "y"), (m) => ({ t: "day", v: DAY_SHORT.indexOf(m[1]!.slice(0, 2)) })],
  [/(?:(?:met|incl\.?|inclusief|min|minus) )?(?:(\d{1,3}) ?(?:min|minuten|')\.? (?:onbetaalde )?(?:middag)?pauze|(?:onbetaalde )?(?:middag)?pauze(?: van)?:? (\d{1,3}) ?(?:min|minuten|')(?![a-z]))/y, (m) => ({ t: "break", v: Number(m[1] ?? m[2]) })],
  [/(\d{1,2}) ?(?:uur(?![a-z])|[hu](\d{2})?(?![\da-z])|:(\d{2})(?: ?(?:uur|[hu]))?(?![\da-z:]))/y, (m) => {
    const minutes = Number(m[2] ?? m[3] ?? 0), value = Number(m[1]) * 60 + minutes;
    return minutes < 60 && value <= 1440 ? { t: "time", v: value } : { t: "stop" };
  }],
  [/vrij(?![a-z])/y, () => ({ t: "free" })],
  [/(?:van|telkens)(?![a-z])/y, () => null],
  [/(?:-|–|—|tot en met(?![a-z])|t\/m(?![a-z])|tot(?![a-z]))/y, () => ({ t: "to" })],
  [/(?:en(?![a-z])|&|\+)/y, () => ({ t: "and" })],
  [/,/y, () => ({ t: "comma" })],
  [/[.;\n]/y, () => ({ t: "stop" })],
];

export const isBlankSchedule = (text: string | null | undefined) => !text || /^[\s.…_-]*$/.test(text);

export function parseContractSchedule(text: string | null | undefined): ParsedSchedule {
  if (!text || isBlankSchedule(text)) return { kind: "empty" };
  const source = text.toLowerCase().replace(/\r/g, "").replace(/\u00a0/g, " ").trim();
  const tokens: Token[] = [];
  for (let at = 0; at < source.length;) {
    let hit = false;
    for (const [pattern, make] of PATTERNS) {
      pattern.lastIndex = at;
      const match = pattern.exec(source);
      if (!match) continue;
      const token = make(match);
      if (token) tokens.push(token);
      at = pattern.lastIndex;
      hit = true;
      break;
    }
    if (!hit) return { kind: "unreadable" };
  }
  const minutes: (number | null)[] = Array.from({ length: 7 }, () => null);
  let i = 0;
  const is = (offset: number, t: Token["t"]) => tokens[i + offset]?.t === t;
  const value = (t: "day" | "time" | "break") => { const token = tokens[i]; if (!token || token.t !== t || !("v" in token)) return null; i++; return token.v; };
  const joined = (next: "day" | "time") => (is(0, "and") || is(0, "comma")) && is(1, next);
  while (i < tokens.length) {
    while (is(0, "stop") || is(0, "comma") || is(0, "and")) i++;
    if (i >= tokens.length) break;
    const days: number[] = [];
    do {
      if (!is(0, "day")) i++;
      const from = value("day");
      if (from == null) return { kind: "unreadable" };
      let to = from;
      if (is(0, "to")) { i++; const end = value("day"); if (end == null || end <= from) return { kind: "unreadable" }; to = end; }
      for (let d = from; d <= to; d++) days.push(d);
    } while (joined("day"));
    let total = 0;
    if (is(0, "free")) i++;
    else {
      let last = -1;
      do {
        if (!is(0, "time")) i++;
        const from = value("time");
        if (from == null || !is(0, "to")) return { kind: "unreadable" };
        i++;
        const to = value("time");
        if (to == null || to <= from || from < last) return { kind: "unreadable" };
        total += to - from;
        last = to;
      } while (joined("time"));
      if (is(0, "comma") && is(1, "break")) i++;
      const rest = value("break");
      if (rest != null) total -= rest;
      if (total <= 0) return { kind: "unreadable" };
    }
    if (i < tokens.length && !is(0, "stop") && !is(0, "comma") && !is(0, "and")) return { kind: "unreadable" };
    for (const d of days) {
      if (minutes[d] != null) return { kind: "unreadable" };
      minutes[d] = total;
    }
  }
  const all = minutes.map((m) => m ?? 0), total = all.reduce((a, b) => a + b, 0);
  return total > 0 ? { kind: "ok", minutes: all, total } : { kind: "unreadable" };
}

/**
 * Wat er in de ondertekende tekst zelf staat over weekuren en uurregeling. De tekst kan vóór het tekenen aangepast zijn,
 * los van de velden van het contract. `undefined` = niet terug te vinden in dit model.
 */
export function signedTextFacts(body: string | null | undefined): { weeklyHours?: number; schedule?: string } {
  if (!body) return {};
  const hours = /verbindt zich om ([\d.,]+) u\/week te werken/.exec(body)?.[1];
  const schedule = /Vaste uurregeling, overeenkomstig:[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*• Variabele uurregeling/.exec(body)?.[1];
  const weeklyHours = hours == null ? NaN : Number(hours.replace(/\./g, "").replace(",", "."));
  return { ...(Number.isFinite(weeklyHours) ? { weeklyHours } : {}), ...(schedule != null ? { schedule: schedule.trim() } : {}) };
}
