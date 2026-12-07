// Text that teaches nothing: narration that only says what the course or its
// subject is, speaks to learners about "the reference" or "the source", or
// repeats another scene. QA's revision agent once wrote such lines into a
// generated course (Dec 2026) to resolve "not backed by the source" findings
// against a one-line prompt, so the same rules guard QA's own changes and
// check every generated lesson. Pure: no model calls.

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "can", "could", "do", "does", "did",
  "each", "for", "from", "had", "has", "have", "how", "if", "in", "into", "is", "it", "its", "it's", "just",
  "may", "more", "most", "much", "must", "no", "not", "of", "on", "one", "or", "other", "our", "out", "over",
  "own", "same", "should", "so", "some", "such", "than", "that", "the", "their", "them", "then", "there",
  "these", "they", "this", "those", "through", "to", "too", "up", "us", "very", "was", "we", "were", "what",
  "when", "where", "which", "while", "who", "why", "will", "with", "would", "you", "your", "you'll", "we'll",
  "also", "only", "both", "all", "any", "about", "between", "within", "without", "here", "now", "next",
  "first", "let's", "lets",
]);

// Words for talking about a course instead of teaching it.
const META_WORDS = new Set([
  "course", "lesson", "module", "unit", "video", "class", "subject", "topic", "introduce", "introduction",
  "cover", "stated", "named", "name", "focus", "learn", "learning", "explore", "overview", "today",
  "introduced", "introducing", "covered", "covering", "provided", "provide", "reference", "source",
  "material", "prompt", "request", "identify", "describe", "discuss", "present", "explain", "define",
  "notation", "symbol", "student", "learner",
]);

// Talk about the course or its subject: "this course introduces X",
// "the subject of the course", "X are the subject this course introduces".
// "The unit of force", "the class defines…" or "subject–verb agreement" are
// real teaching, so only "this/our course…", "the course/lesson" and the
// course's "subject" count.
const COURSE_TALK = new RegExp(
  [
    String.raw`\b(?:this|our)\s+(?:course|lesson|module|unit|video|class)\b`,
    String.raw`\bthe\s+(?:course|lesson)\b`,
    String.raw`\b(?:stated|named|main)\s+subject\b`,
    String.raw`\bsubject\s+(?:of|for)\s+(?:the|this|our)\s+(?:course|lesson)\b`,
    String.raw`\b(?:is|are|as)\s+the\s+subject\b`,
    String.raw`\bwhat\s+subject\b`,
  ].join("|"),
  "i",
);

// Course talk counts only in a short text: a real overview ("In this lesson
// you'll apply Euler's method and see how step size affects error") teaches.
const SHORT_TEXT_WORDS = 8;

// Learner-facing text never mentions the material QA checked against. Kept
// to how a checker talks about its source: "the source of heat", "a
// reference frame", "the reference does not take ownership" (Rust), "the
// source provides 5 V", "the user's request" (HTTP), "write the prompt" or
// "real source documents" are real teaching.
const SOURCE_TALK = [
  /\b(?:provided|approved|given|supplied|course)\s+(?:reference|references|source|sources)\b/i,
  /\bsource\s+prompt\b/i,
  /\b(?:named|stated|given|listed)\s+in\s+the\s+(?:reference|references|source|request|prompt)\b/i,
  /\bthe\s+(?:references?|source(?:\s+material)?|request)\s+(?:does\s+not|doesn't|do\s+not|don't|did\s+not)\s+(?:discuss|cover|define|explain|mention|describe|support|specify|address)\b/i,
  /\bthe\s+(?:references?|source)\s+identif(?:y|ies)\b/i,
];

// Content words: lower case, without stop words or course talk, lightly
// singularised so "equations" matches "equation".
export function contentWords(text: string): string[] {
  return (text.toLowerCase().replace(/[‘’]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [])
    .map((word) => word.replace(/^'+|'+$/g, ""))
    .filter((word) => word.length >= 2 && !STOP_WORDS.has(word))
    .map(singular)
    .filter((word) => !META_WORDS.has(word));
}

// The lesson's own subject words (title, objectives, topics) and their
// acronyms ("Ordinary Differential Equations" → "ode"), which a sentence
// that only names the subject repeats without teaching anything.
export function lessonTerms(phrases: Array<string | null | undefined>): Set<string> {
  const terms = new Set<string>();

  for (const phrase of phrases) {
    if (!phrase) {
      continue;
    }

    for (const word of contentWords(phrase)) {
      terms.add(word);
    }

    for (const acronym of acronymsIn(phrase)) {
      terms.add(acronym);
    }
  }

  return terms;
}

// Text that talks about the course or subject and has fewer than three words
// of its own once the subject's words are set aside.
export function talksOnlyAboutCourse(text: string, terms: ReadonlySet<string> = new Set()): boolean {
  if (!COURSE_TALK.test(text) || contentWords(text).length >= SHORT_TEXT_WORDS) {
    return false;
  }

  return ownWords(text, terms).length < 3;
}

export function mentionsSource(text: string): boolean {
  return SOURCE_TALK.some((pattern) => pattern.test(text));
}

// Two scenes saying nearly the same thing: they share most of their content
// words in both directions, so a long scene that builds on a short overview
// is not a repeat. The subject's own words, which every scene shares, don't
// count. Only for texts long enough to judge.
export function nearDuplicate(
  left: string,
  right: string,
  threshold = 0.8,
  terms: ReadonlySet<string> = new Set(),
): boolean {
  const a = new Set(contentWords(left).filter((word) => !terms.has(word)));
  const b = new Set(contentWords(right).filter((word) => !terms.has(word)));

  if (a.size === 0 || b.size === 0) {
    return false;
  }

  if (sameSet(a, b)) {
    return true;
  }

  const smaller = a.size <= b.size ? a : b;
  const larger = smaller === a ? b : a;

  if (smaller.size < 5) {
    return false;
  }

  const shared = [...smaller].filter((word) => larger.has(word)).length;

  // Most of the shorter one is in the longer one, and the longer one adds
  // little of its own.
  return shared / smaller.size >= threshold && shared / larger.size >= REPEAT_MIN_SHARE_OF_LONGER;
}

const REPEAT_MIN_SHARE_OF_LONGER = 0.6;

// A substantial text cut to a fraction of its length.
export function shrinksTeaching(before: string, after: string): boolean {
  const old = before.trim();

  return old.length >= 150 && after.trim().length < old.length * 0.4;
}

// Why a text would teach nothing, or null. Used by the revision guard and the
// structural check, which word their findings differently.
export type TeachingProblem = "course_talk" | "source_talk";

export function teachingProblem(text: string, terms: ReadonlySet<string> = new Set()): TeachingProblem | null {
  if (!text.trim()) {
    return null;
  }

  if (mentionsSource(text)) {
    return "source_talk";
  }

  return talksOnlyAboutCourse(text, terms) ? "course_talk" : null;
}

function ownWords(text: string, terms: ReadonlySet<string>): string[] {
  return contentWords(text).filter((word) => !terms.has(word) && !isAcronymOf(word, terms));
}

// "odes" next to the term "ode", or an acronym written with its plural.
function isAcronymOf(word: string, terms: ReadonlySet<string>): boolean {
  return terms.has(word.replace(/s$/, ""));
}

function acronymsIn(phrase: string): string[] {
  const acronyms: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 2) {
      acronyms.push(run.map((word) => word[0]).join("").toLowerCase());
    }

    run = [];
  };

  for (const word of phrase.split(/[^\p{L}\p{N}]+/u)) {
    if (/^\p{Lu}/u.test(word)) {
      run.push(word);
    } else {
      flush();
    }
  }

  flush();

  // Acronyms the phrase spells out itself, such as "(ODEs)".
  for (const match of phrase.matchAll(/\b(\p{Lu}{2,})s?\b/gu)) {
    acronyms.push(match[1].toLowerCase());
  }

  return acronyms;
}

function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }

  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) {
    return word.slice(0, -1);
  }

  return word;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((word) => b.has(word));
}
