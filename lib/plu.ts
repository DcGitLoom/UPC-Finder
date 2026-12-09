import pluData from "@/data/plu.json";

/*
 * Produce: AI name -> PLU from the official IFPS list in data/plu.json.
 * The AI never supplies the number; it only names the item ("Gala apple").
 *
 * Result:
 * - found:   exactly one code matches.
 * - choices: 2-4 codes match equally well (usually small vs large, or two colours).
 *            The associate picks the one in their hand. Never a silent guess.
 * - none:    no match, or too many to choose from.
 * Organic adds a leading 9 to the 4-digit code.
 */

export type PluItem = {
  plu: string;
  commodity: string;
  variety: string;
  size: string;
  aka: string;
  measure: string;
  category: string;
};

export type PluOption = { code: string; label: string; size: string; measure: string };

export type PluMatch =
  | { kind: "found"; option: PluOption }
  | { kind: "choices"; options: PluOption[] }
  | { kind: "none" };

export const MAX_CHOICES = 4;

export const PLU_ITEMS: readonly PluItem[] = (pluData as { items: PluItem[] }).items;

/** The usual variety when the AI names only the kind of produce ("banana", "lime"). */
export const DEFAULT_VARIETY: Record<string, string> = {
  AVOCADOS: "Hass",
  BANANAS: "Yellow (includes Cavendish)",
  CABBAGE: "Green",
  CARROTS: "Loose",
  CELERY: "Bunch",
  CUCUMBER: "Green/Ridge/Short",
  GARLIC: "Regular",
  "GINGER ROOT": "Regular",
  KIWIFRUIT: "Regular",
  LIMES: "Regular (incl. Persian, Tahiti & Bearss)",
  ONIONS: "Yellow/Brown",
  "SWEET POTATO/YAM/KUMARA": "Red/Orangy Red Flesh",
  TOMATOES: "Regular - Red",
};

/* Words that say nothing about which code it is. */
const NAME_NOISE = new Set([
  "a", "an", "the", "of", "and", "with", "fresh", "whole", "loose", "organic", "conventional",
  "produce", "each", "raw", "natural", "piece", "variety", "type",
]);
const VARIETY_NOISE = new Set(["regular", "field", "grown", "all", "size", "and", "conventional"]);
const SIZE_WORDS = new Set(["small", "medium", "large", "extra", "jumbo", "mini"]);
const SYNONYMS: Record<string, string> = { kiwi: "kiwifruit", courgette: "zucchini", cos: "romaine" };

function stem(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(oes|ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !/(ss|us)$/.test(word)) return word.slice(0, -1);
  return word;
}

export function tokens(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => stem(SYNONYMS[w] ?? w));
}

/* ---------- Pre-computed per item ---------- */

type Prepared = {
  item: PluItem;
  /** Each alternative name of the commodity, e.g. "SWEET POTATO/YAM" -> [[sweet, potato], [yam]]. */
  commodityAlts: string[][];
  /** Every word that describes the item (commodity, variety, also-known-as). */
  words: Set<string>;
  /** Variety parts that must be named to be an exact match, e.g. "Bell, Field Grown - Green". */
  facets: string[][][];
};

function alternatives(text: string): string[][] {
  return text
    .split(/[/()]/)
    .map((part) => tokens(part))
    .filter((t) => t.length > 0);
}

const NOTE = /\((?:incl|includes|include|e\.?g|all others|synonymous)\b[^)]*\)/gi;
const COLOUR = /\((red|yellow|green|orange|white|purple|brown|black|gold|golden|pink)\)/gi;

/**
 * The variety details that tell this code apart, e.g.
 * "Bell, Field Grown - Green" -> [bell] [field grown] [green];
 * "Plum/Italian/Saladette/Roma (Yellow)" -> [plum | italian | saladette | roma] [yellow].
 * "(includes Cavendish)" notes don't count; "(Scallions)" is another name.
 */
function varietyFacets(variety: string): string[][][] {
  const colours: string[] = [];
  const core = variety
    .replace(NOTE, " ")
    .replace(COLOUR, (_, colour: string) => {
      colours.push(colour);
      return " ";
    })
    .replace(/[()]/g, "/");
  return [...core.split(/\s+-\s+|,|;|\.\s*/), ...colours]
    .map((facet) => facet.split("/").map((alt) => tokens(alt)).filter((t) => t.length > 0))
    .filter((alts) => alts.length > 0 && !alts.every((alt) => alt.every((w) => VARIETY_NOISE.has(w))));
}

function prepare(item: PluItem): Prepared {
  const facets = varietyFacets(item.variety);
  return {
    item,
    commodityAlts: alternatives(item.commodity),
    words: new Set([...tokens(item.commodity), ...tokens(item.variety), ...tokens(item.aka)]),
    facets,
  };
}

const PREPARED = PLU_ITEMS.map(prepare);

const contains = (have: Set<string>, need: string[]) => need.every((w) => have.has(w));

function label(item: PluItem): string {
  const commodity = item.commodity
    .replace(/\(.*?\)/g, "")
    .split("/")[0]
    .trim()
    .toLowerCase();
  const variety = item.variety.replace(NOTE, "").replace(/\s+/g, " ").trim();
  return variety ? `${variety} (${commodity})` : commodity.charAt(0).toUpperCase() + commodity.slice(1);
}

export function toOption(item: PluItem, organic: boolean): PluOption {
  return {
    code: organic ? `9${item.plu}` : item.plu,
    label: organic ? `${label(item)}, organic` : label(item),
    size: item.size,
    measure: item.measure,
  };
}

/** Match an AI description of produce ("Gala apple", variant "", organic false) to the PLU list. */
export function matchPlu(name: string, variant: string, organic: boolean, items = PREPARED): PluMatch {
  const all = tokens(`${name} ${variant}`).filter((w) => !NAME_NOISE.has(w));
  const sizeWords = all.filter((w) => SIZE_WORDS.has(w));
  const query = [...new Set(all.filter((w) => !SIZE_WORDS.has(w)))];
  if (query.length === 0) return { kind: "none" };
  const have = new Set(query);

  // Every word the AI used must describe the item.
  let candidates = items.filter((p) => query.every((w) => p.words.has(w)));
  // If the commodity itself was named ("apple"), ignore items that only mention it in a variety
  // ("Apple/Manzano" bananas).
  const byCommodity = candidates.filter((p) => p.commodityAlts.some((alt) => contains(have, alt)));
  if (byCommodity.length > 0) candidates = byCommodity;
  if (candidates.length === 0) return { kind: "none" };

  // Only the commodity was named ("banana"): use its usual variety, if it has one.
  const commodityWords = new Set(byCommodity.flatMap((p) => p.commodityAlts.flat()));
  if (byCommodity.length > 0 && query.every((w) => commodityWords.has(w))) {
    const defaults = candidates.filter((p) => DEFAULT_VARIETY[p.item.commodity] === p.item.variety);
    if (defaults.length > 0) candidates = defaults;
  }

  // Size named ("large Hass avocado"): keep that size, if the list has it.
  if (sizeWords.length > 0) {
    const sized = candidates.filter((p) => sizeWords.every((w) => tokens(p.item.size).includes(w)));
    if (sized.length > 0) candidates = sized;
  }

  // Best = fewest variety details the AI didn't mention ("Greenhouse", "On the Vine").
  const extras = (p: Prepared) => p.facets.filter((alts) => !alts.some((alt) => contains(have, alt))).length;
  const best = Math.min(...candidates.map(extras));
  const top = candidates.filter((p) => extras(p) === best);

  const options = top.map((p) => toOption(p.item, organic));
  if (options.length === 1) return { kind: "found", option: options[0] };
  if (options.length <= MAX_CHOICES) return { kind: "choices", options };
  return { kind: "none" };
}
