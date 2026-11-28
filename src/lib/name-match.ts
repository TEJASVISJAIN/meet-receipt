export interface Candidate {
  id: number;
  email: string;
  name: string;
  aliases: string[];
}

export type MatchMethod = "email" | "exact" | "alias" | "fuzzy";

/** Lower-cased words with accents, punctuation and "(anything in brackets)" removed. */
export function nameTokens(value: string): string[] {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const same = (a: string, b: string) => nameTokens(a).join(" ") === nameTokens(b).join(" ") && nameTokens(a).length > 0;

/**
 * Matches a meeting display name to a roster person, most certain first: email, exact name, stored
 * alias, then a fuzzy match where every word of the display name is part of exactly one person's
 * name (invitees preferred). "Rohan's iPhone" stays unmatched: "iphone" is in nobody's name.
 */
export function matchName(
  displayName: string,
  email: string | null,
  roster: Candidate[],
  inviteeIds: Set<number>,
): { personId: number; method: MatchMethod } | null {
  if (email) {
    const byEmail = roster.find((person) => person.email === email.toLowerCase());
    if (byEmail) return { personId: byEmail.id, method: "email" };
  }
  const exact = roster.filter((person) => same(person.name, displayName));
  if (exact.length === 1) return { personId: exact[0].id, method: "exact" };
  const alias = roster.filter((person) => person.aliases.some((value) => same(value, displayName)));
  if (alias.length === 1) return { personId: alias[0].id, method: "alias" };

  const words = nameTokens(displayName);
  if (words.length === 0) return null;
  const fits = (person: Candidate) => {
    const personWords = new Set(nameTokens(person.name));
    return words.every((word) => personWords.has(word));
  };
  const invited = roster.filter((person) => inviteeIds.has(person.id) && fits(person));
  if (invited.length === 1) return { personId: invited[0].id, method: "fuzzy" };
  if (invited.length > 1) return null;
  const anyone = roster.filter(fits);
  return anyone.length === 1 ? { personId: anyone[0].id, method: "fuzzy" } : null;
}
