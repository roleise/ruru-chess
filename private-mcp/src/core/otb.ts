/**
 * OTB Tournaments — καθαρή λογική (κοινή για server & browser):
 * - Schema v2.2–v2.4 (ruruchess-otb-index) με αμυντική ανάλυση (παραλείπει κατεστραμμένες εγγραφές χωρίς crash)
 * - Τοπικό προφίλ (Elo, τίτλος, γυναίκα παίκτρια) για τις προσφορές «δωρεάν για εσένα», ήπειροι, ημερολόγιο .ics
 * - Αυστηρός έλεγχος πρωτοκόλλου εξωτερικών συνδέσμων (μόνο http/https)
 * - 100% τοπικό φιλτράρισμα & ταξινόμηση (χωρίς καμία τηλεμετρία ή κλήση δικτύου)
 * - Υπολογισμός αντικειμενικών στατιστικών συμμετεχόντων από τοπικό .xlsx του Chess-Results
 */

import { googleTranslateCode, intlLocale, type AppLang } from './lang.ts';

export type TimeControlCategory = 'classical' | 'rapid' | 'blitz' | 'mixed' | 'unknown';

export interface OtbEligibility {
  open_to_public: boolean | null;
  age_restriction: string | null;
  gender_restriction: string | null;
  federation_restriction: string | null;
  max_participants: number | null;
  registration_deadline: string | null;
  on_site_registration_allowed: boolean | null;
}

export interface OtbLocation {
  country_code: string | null;
  city: string | null;
  venue: string | null;
  transit_note: string | null;
  google_maps_url: string | null;
}

export interface OtbDates {
  start_date: string | null;
  end_date: string | null;
  rounds: number | null;
  max_rounds_per_day: number | null;
  base_minutes: number | null;
  increment_seconds: number | null;
  time_control_category: TimeControlCategory;
  time_control_text: string | null;
}

export interface OtbRating {
  fide_rated: boolean | null;
  national_systems: string[];
  norms_possible: boolean | null;
}

export interface OtbSection {
  name: string;
  elo_min: number | null;
  elo_max: number | null;
  rating_basis: string | null;
  age_restriction?: string | null;
  rounds: number | null;
  fide_rated: boolean | null;
  fee_min_amount: number | null;
  fee_standard_amount: number | null;
  fee_late_amount: number | null;
  fee_currency: string | null;
  fee_standard_eur: number | null;
  titled_free_from: string | null;
  prize_total_amount: number | null;
  prize_first_place_amount: number | null;
  prize_currency: string | null;
  prize_total_eur: number | null;
  prize_first_place_eur: number | null;
}

export interface OtbPrizesSummary {
  stated_total_amount: number | null;
  computed_total_amount: number | null;
  currency: string | null;
  total_eur: number | null;
  first_place_amount: number | null;
  first_place_eur: number | null;
  non_cash_prizes: string | null;
  has_elo_category_prizes: boolean | null;
  conditional_on_entries: boolean | null;
  tax_note: string | null;
  original_text: string | null;
  has_women_prizes: boolean | null;
  women_first_prize_amount: number | null;
  women_first_prize_eur: number | null;
  women_prizes_total_amount: number | null;
  women_prizes_total_eur: number | null;
  women_itemized_amounts: number[];
  has_youth_prizes: boolean | null;
  has_senior_prizes: boolean | null;
}

/** Προσφορές της προκήρυξης (schema 2.4)· οι τίτλοι είναι όπως τους γράφει η προκήρυξη (GM, WIM…). */
export interface OtbOffers {
  free_entry_titles: string[];
  free_entry_min_elo: number | null;
  free_entry_women_min_elo: number | null;
  discount_categories: string[];
  discount_min_elo: number | null;
  has_accommodation_offers: boolean | null;
  free_accommodation_titles: string[];
  free_accommodation_min_elo: number | null;
  free_accommodation_women_min_elo: number | null;
  has_hotel_discounts_for_all: boolean | null;
  has_travel_stipend: boolean | null;
  summary: string | null;
  original_text: string | null;
  /**
   * Ποιος παίρνει δωρεάν συμμετοχή / διαμονή: όλα τα πεδία ενός κανόνα ισχύουν μαζί (AND), αρκεί ένας κανόνας (OR).
   * Κενό σε παλιές εγγραφές· τότε ισχύουν τα επίπεδα πεδία free_* όπως πριν.
   */
  rules: OtbOfferRule[];
}

export type OtbOfferBenefit = 'free_entry' | 'free_accommodation';

export interface OtbOfferRule {
  benefit: OtbOfferBenefit;
  title: OtbTitle | null;
  min_elo: number | null;
  women_only: boolean;
  /** λίγες θέσεις: «οι πρώτοι 10», με σειρά εγγραφής ή με έγκριση του διοργανωτή */
  limited: boolean;
  /** λίγες λέξεις για το όριο, όπως η προκήρυξη (π.χ. «first 10») */
  note: string | null;
}

export type OtbVerificationStatus = 'verified' | 'partial' | 'needs_review';

export interface OtbVerification {
  /** null: εγγραφή 2.3 χωρίς αυτόματη επαλήθευση */
  status: OtbVerificationStatus | null;
  flags: string[];
}

export interface OtbEntryFeeSummary {
  is_free_for_all: boolean | null;
  min_eur: number | null;
  max_eur: number | null;
  early_bird_deadline: string | null;
  titled_conditions: string | null;
  original_text: string | null;
}

export interface OtbLinks {
  official_source_url: string | null;
  brochure_url: string | null;
  registration_url: string | null;
  live_list_url: string | null;
}

export interface OtbTournament {
  id: string;
  title: string;
  title_en: string | null;
  source_adapter: string | null;
  eligibility: OtbEligibility;
  location: OtbLocation;
  dates: OtbDates;
  rating: OtbRating;
  sections: OtbSection[];
  prizes_summary: OtbPrizesSummary;
  entry_fee_summary: OtbEntryFeeSummary;
  accommodation_summary: string | null;
  links: OtbLinks;
  offers: OtbOffers;
  verification: OtbVerification;
  warnings: string[];
}

export interface OtbCatalogPayload {
  tournaments: OtbTournament[];
  source: 'remote' | 'cache' | 'local';
  sourceLabel: string;
  fetchedAt: number;
  generatedAt: string | null;
  etag: string | null;
  stale: boolean;
  error: string | null;
  skippedInvalid: number;
}

export type OtbSort = 'soonest' | 'prizes' | 'firstPrize' | 'womenPrizes' | 'fee' | 'bestOffers';
export type OtbAgeGroup = 'all' | 'adult' | 'u12' | 'u16' | 'u18' | 'u20' | 's50' | 's65';

/** Τίτλοι FIDE: ανοιχτή σειρά GM > IM > FM > CM, γυναικεία σειρά WGM > WIM > WFM > WCM. */
export type OtbTitle = 'GM' | 'IM' | 'FM' | 'CM' | 'WGM' | 'WIM' | 'WFM' | 'WCM';
export const OTB_TITLES: readonly OtbTitle[] = ['GM', 'IM', 'FM', 'CM', 'WGM', 'WIM', 'WFM', 'WCM'];

/** Το τοπικό προφίλ του χρήστη (μένει μόνο στον υπολογιστή του). */
export interface OtbProfile {
  myElo: number | null;
  myTitle: OtbTitle | null;
  isWoman: boolean;
  myAge?: number | null;
}

export interface OtbFilters extends OtbProfile {
  myAge: number | null;
  query: string;
  /** ISO-2 κωδικοί· κενός πίνακας = όλος ο κόσμος */
  countries: string[];
  openOnly: boolean;
  timeControl: 'all' | 'classical' | 'rapid' | 'blitz' | 'mixed';
  fideOnly: boolean;
  maxFeeEur: number | null;
  minPrizeEur: number | null;
  ageGroup: OtbAgeGroup;
  dateFrom: string;
  dateTo: string;
  freeForMe: boolean;
  /** δωρεάν διαμονή με βάση το προφίλ (τίτλος / Elo / γυναίκα) */
  freeAccommodationForMe: boolean;
  /** τουλάχιστον μία προσωπική παροχή: δωρεάν διαμονή, δωρεάν συμμετοχή ή έκπτωση που ταιριάζει στο προφίλ */
  offersForMe: boolean;
  /** εκπτωτικές τιμές ξενοδοχείου για όλους τους συμμετέχοντες */
  hotelDiscountsForAll: boolean;
  feeDiscounts: boolean;
  womenPrizes: boolean;
  normsOnly: boolean;
  eloCategoryPrizes: boolean;
  shortOnly: boolean;
  favoritesOnly: boolean;
  sort: OtbSort;
}

export const DEFAULT_OTB_FILTERS: OtbFilters = {
  query: '',
  countries: [],
  openOnly: true,
  timeControl: 'all',
  fideOnly: false,
  myElo: null,
  myTitle: null,
  isWoman: false,
  myAge: null,
  maxFeeEur: null,
  minPrizeEur: null,
  ageGroup: 'all',
  dateFrom: '',
  dateTo: '',
  freeForMe: false,
  freeAccommodationForMe: false,
  offersForMe: false,
  hotelDiscountsForAll: false,
  feeDiscounts: false,
  womenPrizes: false,
  normsOnly: false,
  eloCategoryPrizes: false,
  shortOnly: false,
  favoritesOnly: false,
  sort: 'soonest',
};

export interface XlsxPlayer {
  rank: number | null;
  title: string;
  name: string;
  fideId: string | null;
  rating: number | null;
  fed: string;
}

export interface XlsxTitleCounts {
  GM: number;
  IM: number;
  FM: number;
  WGM: number;
  WIM: number;
  CM: number;
  WFM: number;
  WCM: number;
}

export interface XlsxFieldStats {
  totalPlayers: number;
  ratedPlayers: number;
  avgElo: number | null;
  top10AvgElo: number | null;
  titles: XlsxTitleCounts;
  federations: number;
}

export interface XlsxScoutResult {
  fileName: string;
  players: XlsxPlayer[];
  stats: XlsxFieldStats;
  warnings: string[];
}

export const OTB_INDEX_REPO = 'ruruchess/ruruchess-otb-index';
export const DEFAULT_OTB_REMOTE_URL = 'https://ruruchess.github.io/ruruchess-otb-index/tournaments.json.gz';

// ---------------------------------------------------------------------------
// Ασφάλεια συνδέσμων (μόνο http / https)

export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function safeHttpUrl(value: unknown): string | null {
  if (!isSafeHttpUrl(value)) return null;
  return value.trim();
}

// ---------------------------------------------------------------------------
// Αμυντική ανάγνωση Schema v2.2 / v2.3

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s : null;
}

function asNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asBool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const s = asString(item);
    if (s) out.push(s);
  }
  return out;
}

function asNumberArray(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v.map(asNumber).filter((n): n is number => n !== null);
}

/**
 * Οι κανόνες προσφορών· ένας κανόνας που δεν διαβάζεται (άγνωστο είδος ή τίτλος, κανένας όρος) πετιέται, ποτέ
 * δεν διευρύνεται (π.χ. σε «όλοι με 2300+» επειδή ο τίτλος του χάθηκε).
 */
function parseOfferRules(v: unknown): OtbOfferRule[] {
  if (!Array.isArray(v)) return [];
  const out: OtbOfferRule[] = [];
  for (const item of v) {
    const r = asRecord(item);
    if (!r || (r.benefit !== 'free_entry' && r.benefit !== 'free_accommodation')) continue;
    const title = r.title === null || r.title === undefined ? null : parseOtbTitle(r.title);
    if (title === null && r.title !== null && r.title !== undefined) continue;
    const elo = asNumber(r.min_elo);
    const min_elo = elo !== null && elo > 0 ? elo : null;
    const women_only = r.women_only === true;
    if (title === null && min_elo === null && !women_only) continue;
    out.push({ benefit: r.benefit, title, min_elo, women_only, limited: r.limited === true, note: asString(r.note)?.slice(0, 60) ?? null });
  }
  return out;
}

function parseVerificationStatus(v: unknown): OtbVerificationStatus | null {
  const s = asString(v);
  return s === 'verified' || s === 'partial' || s === 'needs_review' ? s : null;
}

function parseTimeControlCategory(v: unknown): TimeControlCategory {
  const s = asString(v)?.toLowerCase();
  if (s === 'classical' || s === 'rapid' || s === 'blitz' || s === 'mixed') return s;
  return 'unknown';
}

function parseSection(raw: unknown): OtbSection | null {
  const r = asRecord(raw);
  if (!r) return null;
  const name = asString(r.name) ?? 'Main';
  return {
    name,
    elo_min: asNumber(r.elo_min),
    elo_max: asNumber(r.elo_max),
    rating_basis: asString(r.rating_basis),
    age_restriction: asString(r.age_restriction),
    rounds: asNumber(r.rounds),
    fide_rated: asBool(r.fide_rated),
    fee_min_amount: asNumber(r.fee_min_amount),
    fee_standard_amount: asNumber(r.fee_standard_amount),
    fee_late_amount: asNumber(r.fee_late_amount),
    fee_currency: asString(r.fee_currency),
    fee_standard_eur: asNumber(r.fee_standard_eur),
    titled_free_from: asString(r.titled_free_from),
    prize_total_amount: asNumber(r.prize_total_amount),
    prize_first_place_amount: asNumber(r.prize_first_place_amount),
    prize_currency: asString(r.prize_currency),
    prize_total_eur: asNumber(r.prize_total_eur),
    prize_first_place_eur: asNumber(r.prize_first_place_eur),
  };
}

const FIDE_TO_ISO2: Record<string, string> = {
  GRE: 'GR',
  GER: 'DE',
  POL: 'PL',
  BUL: 'BG',
  ROU: 'RO',
  SRB: 'RS',
  ITA: 'IT',
  FRA: 'FR',
  ESP: 'ES',
  AUT: 'AT',
  CZE: 'CZ',
  HUN: 'HU',
  CRO: 'HR',
  CYP: 'CY',
  TUR: 'TR',
  NED: 'NL',
  BEL: 'BE',
  SUI: 'CH',
  ENG: 'GB',
  SCO: 'GB',
  WLS: 'GB',
  GBR: 'GB',
  POR: 'PT',
  SLO: 'SI',
  SVK: 'SK',
  SWE: 'SE',
  NOR: 'NO',
  DEN: 'DK',
  FIN: 'FI',
  IRL: 'IE',
  UKR: 'UA',
  BIH: 'BA',
  MNE: 'ME',
  MKD: 'MK',
  ALB: 'AL',
  USA: 'US',
  CAN: 'CA',
  IND: 'IN',
  AUS: 'AU',
  BRA: 'BR',
  ARG: 'AR',
  UAE: 'AE',
};

function normalizeCountryCode(raw: string | null): string | null {
  if (!raw) return null;
  const up = raw.trim().toUpperCase();
  if (FIDE_TO_ISO2[up]) return FIDE_TO_ISO2[up];
  return /^[A-Z]{2}$/.test(up) ? up : null;
}

function parseTournament(raw: unknown, idx: number): OtbTournament | null {
  const r = asRecord(raw);
  if (!r) return null;
  if (r.hidden === true || r.is_tournament_announcement === false) return null;

  const title = asString(r.title);
  if (!title) return null;

  const id = asString(r.id) ?? `otb-${idx}`;
  const elig = asRecord(r.eligibility);
  const loc = asRecord(r.location);
  const dates = asRecord(r.dates);
  const rating = asRecord(r.rating);
  const prizes = asRecord(r.prizes_summary);
  const fees = asRecord(r.entry_fee_summary);
  const links = asRecord(r.links);
  const offers = asRecord(r.offers);
  const verification = asRecord(r.verification);
  const upperList = (v: unknown) => asStringArray(v).map((s) => s.toUpperCase());

  const sections: OtbSection[] = [];
  if (Array.isArray(r.sections)) {
    for (const s of r.sections) {
      const parsed = parseSection(s);
      if (parsed) sections.push(parsed);
    }
  }

  const countryCode = normalizeCountryCode(asString(loc?.country_code));

  const officialSource =
    safeHttpUrl(links?.official_source_url) ?? safeHttpUrl(r.source_url) ?? safeHttpUrl(r.source);

  return {
    id,
    title,
    title_en: asString(r.title_en),
    source_adapter: asString(r.source_adapter),
    eligibility: {
      open_to_public: asBool(elig?.open_to_public),
      age_restriction: asString(elig?.age_restriction),
      gender_restriction: asString(elig?.gender_restriction),
      federation_restriction: asString(elig?.federation_restriction),
      max_participants: asNumber(elig?.max_participants),
      registration_deadline: asString(elig?.registration_deadline),
      on_site_registration_allowed: asBool(elig?.on_site_registration_allowed),
    },
    location: {
      country_code: countryCode,
      city: asString(loc?.city),
      venue: asString(loc?.venue),
      transit_note: asString(loc?.transit_note),
      google_maps_url: safeHttpUrl(loc?.google_maps_url),
    },
    dates: {
      start_date: asString(dates?.start_date),
      end_date: asString(dates?.end_date),
      rounds: asNumber(dates?.rounds),
      max_rounds_per_day: asNumber(dates?.max_rounds_per_day),
      base_minutes: asNumber(dates?.base_minutes),
      increment_seconds: asNumber(dates?.increment_seconds),
      time_control_category: parseTimeControlCategory(dates?.time_control_category),
      time_control_text: asString(dates?.time_control_text),
    },
    rating: {
      fide_rated: asBool(rating?.fide_rated),
      national_systems: asStringArray(rating?.national_systems),
      norms_possible: asBool(rating?.norms_possible),
    },
    sections,
    prizes_summary: {
      stated_total_amount: asNumber(prizes?.stated_total_amount),
      computed_total_amount: asNumber(prizes?.computed_total_amount),
      currency: asString(prizes?.currency),
      total_eur: asNumber(prizes?.total_eur),
      first_place_amount: asNumber(prizes?.first_place_amount),
      first_place_eur: asNumber(prizes?.first_place_eur),
      non_cash_prizes: asString(prizes?.non_cash_prizes),
      has_elo_category_prizes: asBool(prizes?.has_elo_category_prizes),
      conditional_on_entries: asBool(prizes?.conditional_on_entries),
      tax_note: asString(prizes?.tax_note),
      original_text: asString(prizes?.original_text),
      has_women_prizes: asBool(prizes?.has_women_prizes),
      women_first_prize_amount: asNumber(prizes?.women_first_prize_amount),
      women_first_prize_eur: asNumber(prizes?.women_first_prize_eur),
      women_prizes_total_amount: asNumber(prizes?.women_prizes_total_amount),
      women_prizes_total_eur: asNumber(prizes?.women_prizes_total_eur),
      women_itemized_amounts: asNumberArray(prizes?.women_itemized_amounts),
      has_youth_prizes: asBool(prizes?.has_youth_prizes),
      has_senior_prizes: asBool(prizes?.has_senior_prizes),
    },
    entry_fee_summary: {
      is_free_for_all: asBool(fees?.is_free_for_all),
      min_eur: asNumber(fees?.min_eur),
      max_eur: asNumber(fees?.max_eur),
      early_bird_deadline: asString(fees?.early_bird_deadline),
      titled_conditions: asString(fees?.titled_conditions),
      original_text: asString(fees?.original_text),
    },
    accommodation_summary: asString(r.accommodation_summary),
    links: {
      official_source_url: officialSource,
      brochure_url: safeHttpUrl(links?.brochure_url),
      registration_url: safeHttpUrl(links?.registration_url),
      live_list_url: safeHttpUrl(links?.live_list_url),
    },
    offers: {
      free_entry_titles: upperList(offers?.free_entry_titles),
      free_entry_min_elo: asNumber(offers?.free_entry_min_elo),
      free_entry_women_min_elo: asNumber(offers?.free_entry_women_min_elo),
      discount_categories: asStringArray(offers?.discount_categories),
      discount_min_elo: asNumber(offers?.discount_min_elo),
      has_accommodation_offers: asBool(offers?.has_accommodation_offers),
      free_accommodation_titles: upperList(offers?.free_accommodation_titles),
      free_accommodation_min_elo: asNumber(offers?.free_accommodation_min_elo),
      free_accommodation_women_min_elo: asNumber(offers?.free_accommodation_women_min_elo),
      has_hotel_discounts_for_all: asBool(offers?.has_hotel_discounts_for_all),
      has_travel_stipend: asBool(offers?.has_travel_stipend),
      summary: asString(offers?.summary),
      original_text: asString(offers?.original_text),
      rules: parseOfferRules(offers?.rules),
    },
    verification: {
      status: parseVerificationStatus(verification?.status),
      flags: asStringArray(verification?.flags),
    },
    warnings: asStringArray(r.warnings),
  };
}

/**
 * Δέχεται είτε top-level πίνακα (`tournaments.json`) είτε wrapper object (`{ tournaments: [...] }`).
 * Παραλείπει κατεστραμμένες εγγραφές χωρίς να ρίξει εξαίρεση.
 */
export function parseOtbCatalog(raw: unknown): {
  tournaments: OtbTournament[];
  skippedInvalid: number;
  generatedAt: string | null;
} {
  let items: unknown[] | null = null;
  let generatedAt: string | null = null;

  if (Array.isArray(raw)) {
    items = raw;
  } else {
    const rec = asRecord(raw);
    if (rec && Array.isArray(rec.tournaments)) {
      items = rec.tournaments;
      generatedAt = asString(rec.generated_at_utc) ?? asString(rec.generatedAt);
    }
  }

  if (!items) {
    return { tournaments: [], skippedInvalid: raw === null || raw === undefined ? 0 : 1, generatedAt: null };
  }

  const tournaments: OtbTournament[] = [];
  const seenIds = new Set<string>();
  let skippedInvalid = 0;

  for (let i = 0; i < items.length; i++) {
    const parsed = parseTournament(items[i], i);
    if (!parsed) {
      skippedInvalid++;
      continue;
    }
    if (seenIds.has(parsed.id)) {
      parsed.id = `${parsed.id}-${i}`;
    }
    seenIds.add(parsed.id);
    tournaments.push(parsed);
  }

  return { tournaments, skippedInvalid, generatedAt };
}

// ---------------------------------------------------------------------------
// Βοηθητικά εμφάνισης & φιλτραρίσματος (100% τοπικά)

/** Κανονικοποίηση κειμένου χωρίς τόνους/διακριτικά (Ελληνικά, Πολωνικά ł→l, Λατινικά). */
export function normalizeSearchText(s: string): string {
  return s
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'l')
    .replace(/ς/g, 'σ')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

export function sectionMatchesElo(section: OtbSection, myElo: number): boolean {
  if (section.elo_min !== null && myElo < section.elo_min) return false;
  if (section.elo_max !== null && myElo > section.elo_max) return false;
  return true;
}

export function formatEloRange(section: OtbSection, openLabel = 'Open'): string {
  const { elo_min: min, elo_max: max } = section;
  if (min !== null && max !== null) return `${Math.round(min)}–${Math.round(max)}`;
  if (min !== null) return `≥${Math.round(min)}`;
  if (max !== null) return `≤${Math.round(max)}`;
  return openLabel;
}

/**
 * Ενδεικτικές ισοτιμίες αναφοράς προς EUR (αξία μίας μονάδας, τέλη 2026· χωρίς κλήση δικτύου) για άμεση σύγκριση
 * ξένων νομισμάτων. BGN/BAM: ακριβές κλείδωμα 1,95583· XOF/XAF (φράγκο CFA): 655,957. Ίδιος πίνακας με το `FX_TO_EUR`
 * του `ruruchess-otb-index/src/schema.py`.
 */
const FX_TO_EUR: Record<string, number> = {
  EUR: 1,
  BGN: 1 / 1.95583,
  BAM: 1 / 1.95583,
  XOF: 1 / 655.957,
  XAF: 1 / 655.957,
  PLN: 0.235,
  CHF: 1.07,
  CZK: 0.0405,
  HUF: 0.0025,
  RSD: 0.00853,
  RON: 0.197,
  GBP: 1.16,
  SEK: 0.091,
  NOK: 0.086,
  DKK: 0.134,
  ISK: 0.007,
  TRY: 0.02,
  MKD: 0.01626,
  ALL: 0.0102,
  UAH: 0.0208,
  MDL: 0.051,
  GEL: 0.32,
  USD: 0.86,
  // Αμερική
  CAD: 0.63,
  MXN: 0.046,
  BRL: 0.157,
  ARS: 0.0006,
  CLP: 0.00091,
  COP: 0.00021,
  PEN: 0.24,
  UYU: 0.021,
  BOB: 0.124,
  PYG: 0.00011,
  DOP: 0.0141,
  CRC: 0.0017,
  GTQ: 0.112,
  TTD: 0.127,
  JMD: 0.0054,
  // Ασία & Ωκεανία
  AUD: 0.57,
  NZD: 0.52,
  INR: 0.0099,
  PKR: 0.003,
  BDT: 0.007,
  LKR: 0.0029,
  NPR: 0.0062,
  CNY: 0.12,
  HKD: 0.11,
  TWD: 0.028,
  JPY: 0.0058,
  KRW: 0.00062,
  MNT: 0.00024,
  SGD: 0.66,
  MYR: 0.2,
  THB: 0.026,
  PHP: 0.015,
  IDR: 0.000053,
  VND: 0.000033,
  AED: 0.234,
  SAR: 0.229,
  QAR: 0.236,
  KWD: 2.8,
  BHD: 2.29,
  OMR: 2.24,
  JOD: 1.21,
  ILS: 0.24,
  KZT: 0.0017,
  UZS: 0.000068,
  KGS: 0.0098,
  AMD: 0.0022,
  AZN: 0.51,
  RUB: 0.0105,
  BYN: 0.27,
  // Αφρική
  ZAR: 0.048,
  EGP: 0.0175,
  MAD: 0.093,
  TND: 0.29,
  DZD: 0.0066,
  NGN: 0.00056,
  KES: 0.0067,
};

export function convertToEur(
  amount: number | null,
  currency: string | null,
): { eur: number; approximate: boolean } | null {
  if (amount === null || !Number.isFinite(amount)) return null;
  const code = (currency ?? 'EUR').trim().toUpperCase();
  const rate = FX_TO_EUR[code];
  if (rate === undefined) return null;
  return { eur: Math.round(amount * rate), approximate: code !== 'EUR' };
}

export function sectionFeeDisplay(section: OtbSection): {
  eurMin: number | null;
  eurMax: number | null;
  approximate: boolean;
  original: string | null;
} {
  const cur = section.fee_currency?.trim().toUpperCase() || null;
  const origRange = (() => {
    if (!cur || cur === 'EUR') return null;
    if (section.fee_standard_amount !== null) return `${Math.round(section.fee_standard_amount)} ${cur}`;
    if (section.fee_min_amount !== null && section.fee_late_amount !== null && section.fee_min_amount !== section.fee_late_amount) {
      return `${Math.round(section.fee_min_amount)}–${Math.round(section.fee_late_amount)} ${cur}`;
    }
    if (section.fee_min_amount !== null) return `${Math.round(section.fee_min_amount)} ${cur}`;
    if (section.fee_late_amount !== null) return `${Math.round(section.fee_late_amount)} ${cur}`;
    return null;
  })();

  if (section.fee_standard_eur !== null) {
    return {
      eurMin: Math.round(section.fee_standard_eur),
      eurMax: Math.round(section.fee_standard_eur),
      approximate: Boolean(cur && cur !== 'EUR'),
      original: origRange,
    };
  }

  if (section.fee_standard_amount !== null) {
    const c = convertToEur(section.fee_standard_amount, cur);
    if (c) return { eurMin: c.eur, eurMax: c.eur, approximate: c.approximate, original: origRange };
  }

  const minConv = convertToEur(section.fee_min_amount, cur);
  const lateConv = convertToEur(section.fee_late_amount, cur);
  if (minConv && lateConv) {
    return {
      eurMin: Math.min(minConv.eur, lateConv.eur),
      eurMax: Math.max(minConv.eur, lateConv.eur),
      approximate: minConv.approximate || lateConv.approximate,
      original: origRange,
    };
  }
  if (minConv) return { eurMin: minConv.eur, eurMax: minConv.eur, approximate: minConv.approximate, original: origRange };
  if (lateConv) return { eurMin: lateConv.eur, eurMax: lateConv.eur, approximate: lateConv.approximate, original: origRange };

  return { eurMin: null, eurMax: null, approximate: false, original: origRange };
}

export function sectionEffectiveFeeEur(section: OtbSection, tournament: OtbTournament): number | null {
  if (tournament.entry_fee_summary.is_free_for_all === true) return 0;
  const cur = section.fee_currency?.trim().toUpperCase() || null;
  if (section.fee_standard_eur !== null) {
    if (section.fee_standard_eur > 0 || !section.titled_free_from) return section.fee_standard_eur;
  }
  if (section.fee_standard_amount !== null) {
    const c = convertToEur(section.fee_standard_amount, cur);
    if (c && (c.eur > 0 || !section.titled_free_from)) return c.eur;
  }
  const fd = sectionFeeDisplay(section);
  // Αν υπάρχει μόνο εύρος (π.χ. 140–390 PLN), αγνοούμε τυχόν 0 από δωρεάν τιτλούχους
  if (fd.eurMin !== null && fd.eurMin > 0) return fd.eurMin;
  if (fd.eurMax !== null && fd.eurMax > 0) return fd.eurMax;
  return null;
}

export interface AgeRule {
  maxAge: number | null;
  minAge: number | null;
  label: string | null;
}

/**
 * Ανιχνεύει ηλικιακό περιορισμό (U8..U20, K12/Κ16, 50+, 65+) χωρίς να μπερδεύει
 * ποτέ όρια Elo (π.χ. U-2000 ή 2300+).
 */
export function extractAgeRule(text: string | null | undefined): AgeRule {
  if (!text) return { maxAge: null, minAge: null, label: null };
  const s = text.trim();
  if (!s) return { maxAge: null, minAge: null, label: null };

  // Συνδυασμένη κατηγορία που περιλαμβάνει ρητά ανοιχτό σκέλος (π.χ. «Open / 50+ / 65+», «Standard Open / Women / Junior U20»): δεν είναι μόνο ηλικιακή
  const segments = s.split(/[\/&,]+/).map((p) => normalizeSearchText(p.trim())).filter(Boolean);
  if (segments.length > 1 && segments.some((p) => /^(?:(?:standard|classical)\s+)?(?:open|ανοιχτ[οα]|γενικ[οα]|all\s+ages)$/.test(p))) {
    return { maxAge: null, minAge: null, label: null };
  }

  // Youth: U8, U-12, U 16, K12, Κ16, Sub-18, Under 14 (αυστηρά 6..20 με όριο ψηφίου ώστε να αγνοεί U-2000!)
  const youthMatches: number[] = [];
  const youthRe = /(?<![A-Za-zΑ-Ωα-ω0-9])(?:U|K|Κ|SUB|UNDER)[\s-]*(0?[6-9]|1\d|20)(?!\d)/gi;
  let ym: RegExpExecArray | null;
  while ((ym = youthRe.exec(s)) !== null) {
    const n = parseInt(ym[1], 10);
    if (n >= 6 && n <= 20) youthMatches.push(n);
  }
  if (youthMatches.length) {
    const maxAge = Math.max(...youthMatches);
    return { maxAge, minAge: null, label: `U${maxAge}` };
  }

  // Senior / min-age: 28+, 30+, 40+, 50+, +50, 65+, +65, S50, S65, O50 (αυστηρά 25..80 για «N+» ώστε να αγνοεί 2300+ Elo και «30+30»)
  const seniorMatches: number[] = [];
  const seniorRe = /(?<!\d)(?:\+\s*(4[5-9]|[5-7]\d|80)|(2[5-9]|[3-7]\d|80)\s*\+(?!\s*\d)|(?<![A-Za-zΑ-Ωα-ω])(?:S|O)[\s-]*(4[5-9]|[5-7]\d|80))(?!\d)/gi;
  let sm: RegExpExecArray | null;
  while ((sm = seniorRe.exec(s)) !== null) {
    const n = parseInt(sm[1] || sm[2] || sm[3], 10);
    if (n >= 25 && n <= 80) seniorMatches.push(n);
  }
  if (seniorMatches.length) {
    const minAge = Math.min(...seniorMatches);
    return { maxAge: null, minAge, label: `${minAge}+` };
  }

  // Λέξεις-κλειδιά βετεράνων/seniors, παιδιών και νέων χωρίς ρητό αριθμό
  const low = normalizeSearchText(s);
  if (/(?<![a-zα-ω0-9])(seniores|senior|senioren|veteran|βετεραν)/i.test(low)) {
    return { maxAge: null, minAge: 50, label: '50+' };
  }
  if (/(?<![a-zα-ω0-9])(young\s+children|children|child|kids?|scholastic|elementary|primary\s+school|παιδικ|νηπι)(?![a-zα-ω0-9])/i.test(low) || /(?<![a-zα-ω0-9])(παιδικ|νηπι)/i.test(low)) {
    return { maxAge: 14, minAge: null, label: 'Children' };
  }
  if (/(?<![a-zα-ω0-9])(youth|juniors?|cadets?|juvenil\w*|jugend|jeunes?)(?![a-zα-ω0-9])/i.test(low) || /(?<![a-zα-ω0-9])(νεων|εφηβ)/i.test(low)) {
    return { maxAge: 18, minAge: null, label: 'Youth' };
  }

  return { maxAge: null, minAge: null, label: null };
}

export function sectionAgeRule(section: OtbSection, tournament?: OtbTournament): AgeRule {
  const own = extractAgeRule([section.name, section.age_restriction ?? '', section.rating_basis ?? ''].join(' '));
  if (own.maxAge !== null || own.minAge !== null) return own;
  if (tournament?.eligibility.age_restriction) {
    return extractAgeRule(tournament.eligibility.age_restriction);
  }
  return { maxAge: null, minAge: null, label: null };
}

export function ageRuleMatchesGroup(rule: AgeRule, group: OtbAgeGroup): boolean {
  if (group === 'all') return true;
  if (rule.maxAge === null && rule.minAge === null) return true; // ανοιχτό σε όλες τις ηλικίες

  switch (group) {
    case 'adult':
      // Ενήλικες (18–49): αποκλείει youth-only (U8..U20) και senior-only (50+/65+)
      return rule.maxAge === null && rule.minAge === null;
    case 'u12':
      if (rule.minAge !== null) return false;
      return rule.maxAge === null || rule.maxAge >= 12;
    case 'u16':
      if (rule.minAge !== null) return false;
      return rule.maxAge === null || rule.maxAge >= 16;
    case 'u18':
      if (rule.minAge !== null) return false;
      return rule.maxAge === null || rule.maxAge >= 18;
    case 'u20':
      if (rule.minAge !== null) return false;
      return rule.maxAge === null || rule.maxAge >= 20;
    case 's50':
      if (rule.maxAge !== null) return false;
      return rule.minAge === null || rule.minAge <= 50;
    case 's65':
      if (rule.maxAge !== null) return false;
      return rule.minAge === null || rule.minAge <= 65;
  }
}

export function ageRuleMatchesAge(rule: AgeRule, age: number): boolean {
  if (!Number.isFinite(age)) return true;
  if (rule.maxAge !== null && age > rule.maxAge) return false;
  if (rule.minAge !== null && age < rule.minAge) return false;
  return true;
}

export function sectionMatchesFilters(
  section: OtbSection,
  tournament: OtbTournament,
  filters: Pick<OtbFilters, 'myElo' | 'maxFeeEur' | 'ageGroup'> & {
    fideOnly?: boolean;
    myAge?: number | null;
    minPrizeEur?: number | null;
  },
): boolean {
  if (filters.fideOnly && section.fide_rated === false) return false;
  if (filters.myElo !== null && Number.isFinite(filters.myElo)) {
    if (!sectionMatchesElo(section, filters.myElo)) return false;
  }
  if (filters.maxFeeEur !== null && Number.isFinite(filters.maxFeeEur)) {
    const secFee = sectionEffectiveFeeEur(section, tournament);
    const effectiveFee = secFee ?? tournamentFeeRangeEur(tournament).min;
    if (effectiveFee === null || effectiveFee > filters.maxFeeEur) return false;
  }
  if (filters.minPrizeEur !== null && filters.minPrizeEur !== undefined && Number.isFinite(filters.minPrizeEur)) {
    if (hasSectionPrizeSplit(tournament)) {
      const secPrize = section.prize_total_eur ?? section.prize_first_place_eur;
      if (secPrize === null || secPrize < filters.minPrizeEur) return false;
    }
  }
  if (filters.myAge !== null && filters.myAge !== undefined && Number.isFinite(filters.myAge)) {
    const rule = sectionAgeRule(section, tournament);
    if (!ageRuleMatchesAge(rule, filters.myAge)) return false;
  }
  if (filters.ageGroup && filters.ageGroup !== 'all') {
    const rule = sectionAgeRule(section, tournament);
    if (!ageRuleMatchesGroup(rule, filters.ageGroup)) return false;
  }
  return true;
}

const SIDE_TC_SECTION_RE =
  /(?<![\p{L}\p{N}])(blitz|bleskov\w*|lightning|bullet|armageddon|rapid|rapide|rapidas|schnellschach|solving|basque|bughouse|fischer\s*random|chess960|tandem|السريع|الخاطف)(?![\p{L}\p{N}])/iu;

const BLITZ_SIDE_RE =
  /(?<![\p{L}\p{N}])(blitz|bleskov\w*|lightning|bullet|armageddon|الخاطف)(?![\p{L}\p{N}])/iu;

const RAPID_SIDE_RE =
  /(?<![\p{L}\p{N}])(rapid|rapide|rapidas|schnellschach|السريع)(?![\p{L}\p{N}])/iu;

const CLOSED_SECTION_NAME_RE =
  /(?<![a-zα-ω0-9])(uzavren\w*|closed|invitational|ferme\w*|cerrad\w*|geschlossen\w*|κλειστ\w*)(?![a-zα-ω0-9])/i;

const CLOSED_SECTION_BASIS_RE =
  /(?<![a-zα-ω0-9])(invitational|closed\s+round[\s-]?robin)(?![a-zα-ω0-9])/i;

const WOMEN_SECTION_RE =
  /(?<![a-zα-ω0-9])(women|woman|female|ladies|girls?|w50\+|w65\+|feminin\w*|damen|femenin\w*|γυναικ\w*|κοριτσ\w*)(?![a-zα-ω0-9])/i;

/**
 * Είναι ο όμιλος παράλληλο Blitz/Rapid/Lightning/Solving side-event μέσα σε ένα κλασικό τουρνουά
 * (π.χ. «Torneo Blitz €10», «Open Lightning €11» ή τσέχικο «Otevřený bleskový turnaj €8»);
 */
function isSideTimeControlSection(section: OtbSection, tournament: OtbTournament): boolean {
  if (tournament.dates.time_control_category !== 'classical' || tournament.sections.length < 2) return false;
  return SIDE_TC_SECTION_RE.test(normalizeSearchText(section.name));
}

/**
 * Είναι ο όμιλος κλειστό τουρνουά νόρμας / round-robin (π.χ. «uzavřený velmistrovský turnaj €527»)
 * που συνυπάρχει με κανονικό ανοιχτό Open στην ίδια προκήρυξη;
 */
function isClosedNormSection(section: OtbSection, tournament: OtbTournament): boolean {
  if (tournament.dates.time_control_category !== 'classical' || tournament.sections.length < 2) return false;
  if (CLOSED_SECTION_NAME_RE.test(normalizeSearchText(section.name))) return true;
  if (section.rating_basis && CLOSED_SECTION_BASIS_RE.test(normalizeSearchText(section.rating_basis))) return true;
  return false;
}

export type OtbSectionSideKind = 'closed' | 'rapid' | 'blitz' | 'side';

/**
 * Σήμανση παράλληλου ή κλειστού ομίλου στον πίνακα (π.χ. Closed για GM/IM norm RR, Rapid/Blitz για side-events)
 * μόνο όταν το τουρνουά έχει και κανονικό κύριο Open όμιλο.
 */
export function sectionSideKind(section: OtbSection, tournament: OtbTournament): OtbSectionSideKind | null {
  const hasMainOpen = tournament.sections.some((s) => !isSideTimeControlSection(s, tournament) && !isClosedNormSection(s, tournament));
  if (!hasMainOpen) return null;
  if (isClosedNormSection(section, tournament)) return 'closed';
  if (isSideTimeControlSection(section, tournament)) {
    const norm = normalizeSearchText(section.name);
    if (BLITZ_SIDE_RE.test(norm)) return 'blitz';
    if (RAPID_SIDE_RE.test(norm)) return 'rapid';
    return 'side';
  }
  return null;
}

/**
 * Είναι ο όμιλος αποκλειστικά για γυναίκες/κορίτσια (π.χ. «Women Section», «WSTCC - women category W50+»);
 * Συνδυασμένοι όμιλοι («Open & Women», «Open and Girls», «Standard Open / Women / Junior U20») ΔΕΝ θεωρούνται women-only.
 */
function isWomenOnlySection(section: OtbSection): boolean {
  const name = section.name.trim();
  if (!name) return false;
  const segments = name.split(/[\/&,]+|\band\b/i).map((p) => normalizeSearchText(p.trim())).filter(Boolean);
  if (segments.length > 1 && segments.some((p) => /^(?:(?:standard|classical)\s+)?(?:open|boys?|men|mixed|general|ανοιχτ[οα]|γενικ[οα]|all\s+ages)$/.test(p))) {
    return false;
  }
  return WOMEN_SECTION_RE.test(normalizeSearchText(name));
}

/**
 * Έχει το τουρνουά τουλάχιστον έναν κύριο ανοιχτό ηλικιακά (και κλασικό, μη-κλειστό) όμιλο,
 * ώστε παράλληλοι ηλικιακοί όμιλοι (π.χ. Group D U12, Group C Children, Seniors 50+) να θεωρούνται side sections;
 */
function tournamentHasOpenAgeMainSection(tournament: OtbTournament): boolean {
  return tournament.sections.some((s) => {
    if (isSideTimeControlSection(s, tournament) || isClosedNormSection(s, tournament)) return false;
    const r = sectionAgeRule(s);
    return r.maxAge === null && r.minAge === null;
  });
}

/**
 * Οι όμιλοι του τουρνουά που ταιριάζουν στον χρήστη:
 * - Σε κλασικά τουρνουά με κύριους ανοιχτούς κλασικούς ομίλους, εξαιρούνται παράλληλα Blitz/Rapid/Lightning/Solving
 *   side-events και (με `openOnly !== false`) κλειστά GM/IM norm round-robin.
 * - Αν ο χρήστης έχει ορίσει `myAge` ή `ageGroup`, εφαρμόζεται ακριβής ηλικιακός έλεγχος.
 * - Όταν δεν έχει οριστεί ηλικία (`myAge == null` και `ageGroup === 'all'`) και το τουρνουά έχει γενικούς ανοιχτούς
 *   ηλικιακά ομίλους, παράλληλοι ηλικιακοί όμιλοι (U12, Children, 28+, 50+) ΔΕΝ ταιριάζουν ούτε περνούν το Max Fee.
 * - Όταν ο χρήστης δεν έχει δηλώσει γυναίκα/W-τίτλο και υπάρχουν μη-γυναικείοι όμιλοι, εξαιρούνται women-only όμιλοι.
 * - Σε αμιγώς νεανικά ή βετεράνων τουρνουά (χωρίς ανοιχτό ηλικιακά όμιλο) επιστρέφονται κανονικά.
 */
export function matchingSectionsForUser(
  tournament: OtbTournament,
  filters: Pick<OtbFilters, 'myElo' | 'maxFeeEur' | 'ageGroup'> & {
    fideOnly?: boolean;
    isWoman?: boolean;
    myTitle?: OtbTitle | null;
    myAge?: number | null;
    minPrizeEur?: number | null;
    openOnly?: boolean;
  },
): OtbSection[] {
  const hasMainTc = tournament.sections.some((s) => !isSideTimeControlSection(s, tournament));
  const hasMainOpen = tournament.sections.some((s) => !isSideTimeControlSection(s, tournament) && !isClosedNormSection(s, tournament));
  const hasExplicitAge =
    (filters.myAge !== null && filters.myAge !== undefined && Number.isFinite(filters.myAge)) ||
    filters.ageGroup !== 'all';
  const hasOpenAge = !hasExplicitAge && tournamentHasOpenAgeMainSection(tournament);
  const woman = profileIsWoman({
    myElo: filters.myElo,
    myTitle: filters.myTitle ?? null,
    isWoman: Boolean(filters.isWoman),
  });
  const hasNonWomenMain = tournament.sections.some(
    (s) => !(hasMainTc && isSideTimeControlSection(s, tournament)) && !(hasMainOpen && isClosedNormSection(s, tournament)) && !isWomenOnlySection(s),
  );
  return tournament.sections.filter((s) => {
    if (hasMainTc && isSideTimeControlSection(s, tournament)) return false;
    if (hasMainOpen && filters.openOnly !== false && isClosedNormSection(s, tournament)) return false;
    if (!woman && hasNonWomenMain && isWomenOnlySection(s)) return false;
    if (hasOpenAge) {
      const r = sectionAgeRule(s);
      if (r.maxAge !== null || r.minAge !== null) return false;
    }
    return sectionMatchesFilters(s, tournament, filters);
  });
}

export function tournamentFeeRangeEur(t: OtbTournament): {
  min: number | null;
  max: number | null;
  isFree: boolean;
  approximate: boolean;
} {
  if (t.entry_fee_summary.is_free_for_all === true) {
    return { min: 0, max: 0, isFree: true, approximate: false };
  }
  const hasMainOpen = t.sections.some((s) => !isSideTimeControlSection(s, t) && !isClosedNormSection(s, t));
  const vals: number[] = [];
  const sideVals: number[] = [];
  const closedVals: number[] = [];
  let approx = false;
  for (const s of t.sections) {
    const isSide = hasMainOpen && isSideTimeControlSection(s, t);
    const isClosed = !isSide && hasMainOpen && isClosedNormSection(s, t);
    const target = isSide ? sideVals : isClosed ? closedVals : vals;
    if (s.fee_standard_eur !== null && s.fee_standard_eur > 0) {
      target.push(s.fee_standard_eur);
      if (!isSide && !isClosed && s.fee_currency && s.fee_currency.toUpperCase() !== 'EUR') approx = true;
    } else {
      const fd = sectionFeeDisplay(s);
      if (fd.eurMin !== null && fd.eurMin > 0) target.push(fd.eurMin);
      if (fd.eurMax !== null && fd.eurMax > 0) target.push(fd.eurMax);
      if (!isSide && !isClosed && fd.approximate) approx = true;
    }
  }
  // Χρήση entry_fee_summary (αγνοώντας 0 τιτλούχων, φθηνά Blitz/Lightning side-events και ακριβά κλειστά norm RR)
  if (t.entry_fee_summary.min_eur !== null && t.entry_fee_summary.min_eur > 0) {
    const pollutedBySide = sideVals.length > 0 && vals.length > 0 && t.entry_fee_summary.min_eur <= Math.max(...sideVals);
    if (!pollutedBySide) vals.push(t.entry_fee_summary.min_eur);
  }
  if (t.entry_fee_summary.max_eur !== null && t.entry_fee_summary.max_eur > 0) {
    const pollutedByClosed = closedVals.length > 0 && vals.length > 0 && t.entry_fee_summary.max_eur >= Math.min(...closedVals);
    if (!pollutedByClosed) vals.push(t.entry_fee_summary.max_eur);
  }
  if (!vals.length) {
    if (t.entry_fee_summary.min_eur === 0 && t.entry_fee_summary.max_eur === 0) {
      return { min: 0, max: 0, isFree: true, approximate: false };
    }
    return { min: null, max: null, isFree: false, approximate: false };
  }
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  return { min, max, isFree: min === 0 && max === 0, approximate: approx };
}

const regionNamesCache: Partial<Record<AppLang, Intl.DisplayNames>> = {};

export function countryDisplayName(code: string, lang: AppLang): string {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return upper;
  try {
    let dn = regionNamesCache[lang];
    if (!dn) {
      dn = new Intl.DisplayNames([intlLocale(lang), 'en'], { type: 'region' });
      // Μερικά συστήματα χωρίς πλήρες ICU επιστρέφουν σιωπηρά τη γλώσσα του συστήματος.
      if (lang !== 'en') {
        const host = new Intl.DisplayNames(undefined, { type: 'region' });
        const hostLang = host.resolvedOptions().locale.split(/[-_]/)[0].toLowerCase();
        if (hostLang !== lang && dn.of('GR') === host.of('GR') && dn.of('DE') === host.of('DE')) dn = new Intl.DisplayNames(['en'], { type: 'region' });
      }
      regionNamesCache[lang] = dn;
    }
    return dn.of(upper) || upper;
  } catch {
    return upper;
  }
}

export function formatTimeControlShort(dates: OtbDates): string | null {
  if (dates.base_minutes !== null && dates.base_minutes > 0) {
    const base = `${Math.round(dates.base_minutes)}'`;
    const inc = dates.increment_seconds !== null ? ` + ${Math.round(dates.increment_seconds)}"` : '';
    return `${base}${inc}`;
  }
  return dates.time_control_text;
}

export function countActiveAdvancedFilters(f: OtbFilters): number {
  let n = 0;
  if (!f.openOnly) n++;
  if (f.fideOnly) n++;
  if (f.timeControl !== 'all') n++;
  if (f.myElo !== null) n++;
  if (f.myAge !== null) n++;
  if (f.maxFeeEur !== null) n++;
  if (f.minPrizeEur !== null) n++;
  if (f.ageGroup !== 'all') n++;
  if (f.dateFrom || f.dateTo) n++;
  for (const k of OFFER_FILTER_KEYS) if (f[k]) n++;
  if (f.sort !== 'soonest') n++;
  return n;
}

/** Τα φίλτρα «ναι/όχι» της ενότητας «Προσφορές & έπαθλα» (με τη σειρά που φαίνονται). */
export const OFFER_FILTER_KEYS = [
  'freeForMe',
  'freeAccommodationForMe',
  'offersForMe',
  'hotelDiscountsForAll',
  'feeDiscounts',
  'womenPrizes',
  'normsOnly',
  'eloCategoryPrizes',
  'shortOnly',
] as const satisfies ReadonlyArray<keyof OtbFilters>;

export function filtersEqual(a: OtbFilters, b: OtbFilters): boolean {
  for (const key of Object.keys(DEFAULT_OTB_FILTERS) as Array<keyof OtbFilters>) {
    if (key === 'countries') {
      if ([...a.countries].sort().join() !== [...b.countries].sort().join()) return false;
    } else if (a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

export function tournamentPrizeEur(t: OtbTournament): number | null {
  if (t.prizes_summary.total_eur !== null) return t.prizes_summary.total_eur;
  const secPrizes = t.sections.map((s) => s.prize_total_eur).filter((n): n is number => n !== null);
  if (!secPrizes.length) return null;
  return secPrizes.reduce((acc, v) => acc + v, 0);
}

/** Το 1ο έπαθλο σε € (της σύνοψης, αλλιώς το μεγαλύτερο 1ο ομίλου). */
export function tournamentFirstPrizeEur(t: OtbTournament): number | null {
  if (t.prizes_summary.first_place_eur !== null) return t.prizes_summary.first_place_eur;
  const firsts = t.sections.map((s) => s.prize_first_place_eur).filter((n): n is number => n !== null);
  return firsts.length ? Math.max(...firsts) : null;
}

export interface OtbCardPrize {
  totalEur: number | null;
  firstEur: number | null;
  nonCash: string | null;
}

export interface OtbMyCardPrize extends OtbCardPrize {
  /** true όταν τα έπαθλα αφορούν ειδικά τον/τους ομίλους που ταιριάζουν στον χρήστη (όχι το γενικό σύνολο όλων των ομίλων) */
  isSectionScoped: boolean;
  /** το γενικό σύνολο του τουρνουά (για επεξηγηματικό tooltip όταν διαφέρει από του ομίλου) */
  overallTotalEur: number | null;
}

/** Έχει το τουρνουά ≥2 ομίλους με χωριστά καταγεγραμμένα χρηματικά έπαθλα ανά όμιλο; */
export function hasSectionPrizeSplit(t: OtbTournament): boolean {
  if (t.sections.length < 2) return false;
  return t.sections.some(
    (s) =>
      (s.prize_total_eur !== null && s.prize_total_eur > 0) ||
      (s.prize_first_place_eur !== null && s.prize_first_place_eur > 0),
  );
}

function hasSectionPrizeContext(
  f: Pick<OtbFilters, 'myElo' | 'maxFeeEur' | 'ageGroup'> & {
    myAge?: number | null;
    minPrizeEur?: number | null;
    fideOnly?: boolean;
  },
): boolean {
  return (
    (f.myElo !== null && Number.isFinite(f.myElo)) ||
    (f.myAge !== null && f.myAge !== undefined && Number.isFinite(f.myAge)) ||
    f.ageGroup !== 'all' ||
    (f.maxFeeEur !== null && Number.isFinite(f.maxFeeEur)) ||
    (f.minPrizeEur !== null && f.minPrizeEur !== undefined && Number.isFinite(f.minPrizeEur)) ||
    Boolean(f.fideOnly)
  );
}

/** Ο όμιλος με τα μεγαλύτερα χρηματικά έπαθλα ανάμεσα σε όσους ταιριάζουν στον χρήστη (ένας παίκτης αγωνίζεται σε έναν όμιλο). */
function bestMatchedPrizeSection(t: OtbTournament, f: OtbFilters): OtbSection | null {
  const matched = matchingSectionsForUser(t, f);
  let best: OtbSection | null = null;
  let bestTotal = -1;
  let bestFirst = -1;
  for (const s of matched) {
    const tot = s.prize_total_eur !== null && s.prize_total_eur > 0 ? s.prize_total_eur : -1;
    const fst = s.prize_first_place_eur !== null && s.prize_first_place_eur > 0 ? s.prize_first_place_eur : -1;
    if (tot < 0 && fst < 0) continue;
    if (tot > bestTotal || (tot === bestTotal && fst > bestFirst)) {
      best = s;
      bestTotal = tot;
      bestFirst = fst;
    }
  }
  return best;
}

/** Τα έπαθλα που πραγματικά διεκδικεί ο χρήστης (του καλύτερου ταιριαστού ομίλου σε multi-section τουρνουά, αλλιώς το γενικό σύνολο). */
export function effectivePrizeEur(t: OtbTournament, f: OtbFilters): number | null {
  if (hasSectionPrizeContext(f) && hasSectionPrizeSplit(t)) {
    const best = bestMatchedPrizeSection(t, f);
    if (!best) return null;
    return best.prize_total_eur ?? best.prize_first_place_eur;
  }
  return tournamentPrizeEur(t);
}

/** Το 1ο έπαθλο που πραγματικά διεκδικεί ο χρήστης (του καλύτερου ταιριαστού ομίλου σε multi-section τουρνουά, αλλιώς το γενικό). */
export function effectiveFirstPrizeEur(t: OtbTournament, f: OtbFilters): number | null {
  if (hasSectionPrizeContext(f) && hasSectionPrizeSplit(t)) {
    const matched = matchingSectionsForUser(t, f);
    const firsts = matched
      .map((s) => s.prize_first_place_eur)
      .filter((n): n is number => n !== null && n > 0);
    return firsts.length ? Math.max(...firsts) : null;
  }
  return tournamentFirstPrizeEur(t);
}

/** Σύνοψη επάθλων για τη μικρή κάρτα της λίστας: σύνολο + 1ο έπαθλο (αν διαφέρει), αλλιώς μόνο 1ο, αλλιώς μη χρηματικά. */
export function cardPrizeSummary(t: OtbTournament): OtbCardPrize | null {
  const rawTotal = tournamentPrizeEur(t);
  const rawFirst = tournamentFirstPrizeEur(t);
  const totalEur = rawTotal !== null && rawTotal > 0 ? rawTotal : null;
  const firstEur = rawFirst !== null && rawFirst > 0 ? rawFirst : null;
  if (totalEur !== null) {
    return { totalEur, firstEur: firstEur !== null && firstEur < totalEur ? firstEur : null, nonCash: null };
  }
  if (firstEur !== null) {
    return { totalEur: null, firstEur, nonCash: null };
  }
  const nonCash = t.prizes_summary.non_cash_prizes?.trim() || null;
  if (nonCash) return { totalEur: null, firstEur: null, nonCash };
  return null;
}

/**
 * Σύνοψη επάθλων της κάρτας προσαρμοσμένη στον χρήστη: όταν έχει ενεργά φίλτρα ομίλου (Elo, ηλικία, Max Fee, Min Prize)
 * και το τουρνουά χωρίζει τα έπαθλα ανά όμιλο, δείχνει τα έπαθλα του καλύτερου ομίλου που ταιριάζει στον χρήστη
 * (π.χ. Groningen Compact €625 · 1ο €300 αντί για το Open A €8.000 · 1ο €2.500).
 */
export function myCardPrizeSummary(t: OtbTournament, f: OtbFilters): OtbMyCardPrize | null {
  const overallTotal = tournamentPrizeEur(t);
  if (hasSectionPrizeContext(f) && hasSectionPrizeSplit(t)) {
    const best = bestMatchedPrizeSection(t, f);
    if (best) {
      const totalEur = best.prize_total_eur !== null && best.prize_total_eur > 0 ? best.prize_total_eur : null;
      const rawFirst = best.prize_first_place_eur !== null && best.prize_first_place_eur > 0 ? best.prize_first_place_eur : null;
      if (totalEur !== null) {
        return {
          totalEur,
          firstEur: rawFirst !== null && rawFirst < totalEur ? rawFirst : null,
          nonCash: null,
          isSectionScoped: true,
          overallTotalEur: overallTotal,
        };
      }
      if (rawFirst !== null) {
        return {
          totalEur: null,
          firstEur: rawFirst,
          nonCash: null,
          isSectionScoped: true,
          overallTotalEur: overallTotal,
        };
      }
    }
    // Όλοι οι ταιριαστοί όμιλοι (π.χ. U12 / Kids) δεν έχουν χρηματικά έπαθλα: μην δείχνεις το €6.000 του Open A!
    const nonCash = t.prizes_summary.non_cash_prizes?.trim() || null;
    if (nonCash) {
      return { totalEur: null, firstEur: null, nonCash, isSectionScoped: true, overallTotalEur: overallTotal };
    }
    return null;
  }
  const base = cardPrizeSummary(t);
  return base ? { ...base, isSectionScoped: false, overallTotalEur: overallTotal } : null;
}

// ---------------------------------------------------------------------------
// Τίτλοι, προσφορές & τοπικό προφίλ

const OPEN_TITLE_RANK: Record<string, number> = { GM: 0, IM: 1, FM: 2, CM: 3 };
const WOMEN_TITLE_RANK: Record<string, number> = { WGM: 0, WIM: 1, WFM: 2, WCM: 3 };

export function parseOtbTitle(v: unknown): OtbTitle | null {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return (OTB_TITLES as readonly string[]).includes(s) ? (s as OtbTitle) : null;
}

/** Ένας W-τίτλος σημαίνει ότι η παίκτρια είναι γυναίκα, ακόμη κι αν δεν τσέκαρε το «Γυναίκα παίκτρια». */
export function profileIsWoman(p: OtbProfile): boolean {
  return p.isWoman || Boolean(p.myTitle && p.myTitle in WOMEN_TITLE_RANK);
}

/**
 * Ικανοποιεί ο τίτλος μου μια προσφορά για τον τίτλο `offered`;
 * - Ίδια σειρά: ο ανώτερος τίτλος παίρνει ό,τι δίνεται στον κατώτερο (GM για προσφορά IM, WGM για WIM).
 * - Μια γυναίκα με ανοιχτό τίτλο παίρνει και τις προσφορές των W-τίτλων του ίδιου ή χαμηλότερου επιπέδου
 *   (γυναίκα GM ≥ WGM, γυναίκα IM ≥ WIM κ.ο.κ.)· οι άνδρες δεν κερδίζουν από προσφορές W-τίτλων.
 */
export function titleQualifies(offered: string, myTitle: OtbTitle | null, isWoman: boolean): boolean {
  if (!myTitle) return false;
  const want = offered.trim().toUpperCase();
  if (want in OPEN_TITLE_RANK) {
    return myTitle in OPEN_TITLE_RANK && OPEN_TITLE_RANK[myTitle] <= OPEN_TITLE_RANK[want];
  }
  if (want in WOMEN_TITLE_RANK) {
    if (myTitle in WOMEN_TITLE_RANK) return WOMEN_TITLE_RANK[myTitle] <= WOMEN_TITLE_RANK[want];
    return isWoman && OPEN_TITLE_RANK[myTitle] <= WOMEN_TITLE_RANK[want];
  }
  return false;
}

/** title: μόνο τίτλος· titleElo: τίτλος και Elo μαζί· elo / womenElo: μόνο Elo· women: κάθε γυναίκα. */
export type OtbFreeReason = 'all' | 'title' | 'titleElo' | 'elo' | 'womenElo' | 'women';

/** Ποιος κανόνας ταίριαξε: ο λόγος, αν οι θέσεις είναι λίγες και η σημείωση του ορίου (π.χ. «first 5»). */
export interface OtbFreeMatch<R extends OtbFreeReason = OtbFreeReason> {
  reason: R;
  limited: boolean;
  note: string | null;
}

/**
 * Οι κανόνες μιας παροχής. Με `offers.rules` μόνο αυτοί· σε παλιές εγγραφές χωρίς κανόνες τα επίπεδα πεδία γίνονται
 * ισοδύναμοι κανόνες ενός όρου (τίτλος ή Elo ή Elo γυναικών), άρα ισχύει η παλιά λογική OR ανάμεσά τους.
 */
export function offerRulesFor(o: OtbOffers, benefit: OtbOfferBenefit): OtbOfferRule[] {
  if (o.rules.length > 0) return o.rules.filter((r) => r.benefit === benefit);
  const flat =
    benefit === 'free_entry'
      ? { titles: o.free_entry_titles, minElo: o.free_entry_min_elo, womenMinElo: o.free_entry_women_min_elo }
      : { titles: o.free_accommodation_titles, minElo: o.free_accommodation_min_elo, womenMinElo: o.free_accommodation_women_min_elo };
  const rule = (title: OtbTitle | null, min_elo: number | null, women_only: boolean): OtbOfferRule => ({
    benefit,
    title,
    min_elo,
    women_only,
    limited: false,
    note: null,
  });
  return [
    ...flat.titles.map(parseOtbTitle).filter((ti): ti is OtbTitle => ti !== null).map((ti) => rule(ti, null, false)),
    ...(flat.minElo !== null ? [rule(null, flat.minElo, false)] : []),
    ...(flat.womenMinElo !== null ? [rule(null, flat.womenMinElo, true)] : []),
  ];
}

/** Όλοι οι όροι του κανόνα ισχύουν για το προφίλ (AND); */
function ruleReason(rule: OtbOfferRule, p: OtbProfile): Exclude<OtbFreeReason, 'all'> | null {
  const woman = profileIsWoman(p);
  if (rule.women_only && !woman) return null;
  if (rule.title && !titleQualifies(rule.title, p.myTitle, woman)) return null;
  if (rule.min_elo !== null) {
    const elo = p.myElo !== null && Number.isFinite(p.myElo) ? p.myElo : null;
    if (elo === null || elo < rule.min_elo) return null;
  }
  if (rule.title) return rule.min_elo !== null ? 'titleElo' : 'title';
  if (rule.min_elo !== null) return rule.women_only ? 'womenElo' : 'elo';
  return 'women';
}

/** Αρκεί ένας κανόνας (OR)· αν ταιριάζουν πολλοί, προτιμάται αυτός χωρίς όριο θέσεων. */
function offerMatch(t: OtbTournament, p: OtbProfile, benefit: OtbOfferBenefit): OtbFreeMatch<Exclude<OtbFreeReason, 'all'>> | null {
  if (isWomenOnly(t) && !profileIsWoman(p)) return null;
  let best: OtbFreeMatch<Exclude<OtbFreeReason, 'all'>> | null = null;
  for (const rule of offerRulesFor(t.offers, benefit)) {
    const reason = ruleReason(rule, p);
    if (!reason) continue;
    if (!rule.limited) return { reason, limited: false, note: null };
    best ??= { reason, limited: true, note: rule.note };
  }
  return best;
}

/**
 * Γιατί η συμμετοχή είναι δωρεάν για τον χρήστη (null = δεν είναι). Βασίζεται μόνο στα δομημένα πεδία
 * (`is_free_for_all` και `offers` του schema 2.4), όχι σε ελεύθερο κείμενο, που μπορεί να έχει περιορισμούς
 * (π.χ. «IM μόνο από την περιφέρεια»). Ένα τουρνουά μόνο για γυναίκες δεν είναι ποτέ «δωρεάν για εσένα» αν δεν
 * είσαι γυναίκα: δεν δικαιούσαι καν συμμετοχή.
 */
export function freeEntryMatch(t: OtbTournament, p: OtbProfile): OtbFreeMatch | null {
  if (isWomenOnly(t) && !profileIsWoman(p)) return null;
  if (t.entry_fee_summary.is_free_for_all === true) return { reason: 'all', limited: false, note: null };
  return offerMatch(t, p, 'free_entry');
}

export function freeAccommodationMatch(t: OtbTournament, p: OtbProfile): OtbFreeMatch<Exclude<OtbFreeReason, 'all'>> | null {
  return offerMatch(t, p, 'free_accommodation');
}

export function freeEntryReason(t: OtbTournament, p: OtbProfile): OtbFreeReason | null {
  return freeEntryMatch(t, p)?.reason ?? null;
}

export function freeAccommodationReason(t: OtbTournament, p: OtbProfile): Exclude<OtbFreeReason, 'all'> | null {
  return freeAccommodationMatch(t, p)?.reason ?? null;
}

/** «Μόνο για γυναίκες» που αλλάζει κάτι: ένας W-τίτλος είναι ήδη μόνο για γυναίκες, σε ανοιχτό τίτλο ή σκέτο Elo όχι. */
function womenOnlyMark(r: OtbOfferRule): boolean {
  return r.women_only && !(r.title && r.title in WOMEN_TITLE_RANK);
}

/**
 * Οι κανόνες σε κείμενο, όπως ισχύουν: «GM ≥ 2550 (first 10) · WGM ≥ 2250 (first 5)», «GM · Elo ≥ 2400 · IM ≥ 2300».
 * Οι σκέτοι τίτλοι χωρίς όριο θέσεων μένουν μαζί («GM, IM»), όπως πριν.
 */
/** Σταθερές ετικέτες OTB χωρίς εξάρτηση από τη γλώσσα της διεπαφής ή δίκτυο. */
const OTB_LABELS: Record<AppLang, { women: string; limited: string; rounds: (n: number) => string; registerBy: string; deadline: string; earlyBird: string }> = {
  el: { women: 'γυναίκες', limited: 'περιορισμένες θέσεις', rounds: (n) => `${n} γύροι`, registerBy: 'Δηλώσεις έως', deadline: 'Λήξη εγγραφών', earlyBird: 'Λήξη έγκαιρης εγγραφής' },
  en: { women: 'women', limited: 'limited spots', rounds: (n) => `${n} rounds`, registerBy: 'Register by', deadline: 'Registration deadline', earlyBird: 'Early-bird deadline' },
  de: { women: 'Frauen', limited: 'begrenzte Plätze', rounds: (n) => `${n} Runden`, registerBy: 'Anmeldung bis', deadline: 'Anmeldeschluss', earlyBird: 'Frühbucherfrist' },
  fr: { women: 'femmes', limited: 'places limitées', rounds: (n) => `Rondes : ${n}`, registerBy: 'Inscription avant le', deadline: 'Date limite d’inscription', earlyBird: 'Date limite du tarif anticipé' },
  es: { women: 'mujeres', limited: 'plazas limitadas', rounds: (n) => `Rondas: ${n}`, registerBy: 'Inscripción hasta', deadline: 'Fecha límite de inscripción', earlyBird: 'Fecha límite de inscripción anticipada' },
  ru: { women: 'женщины', limited: 'количество мест ограничено', rounds: (n) => `Туров: ${n}`, registerBy: 'Регистрация до', deadline: 'Окончание регистрации', earlyBird: 'Окончание льготной регистрации' },
  uk: { women: 'жінки', limited: 'кількість місць обмежена', rounds: (n) => `Турів: ${n}`, registerBy: 'Реєстрація до', deadline: 'Завершення реєстрації', earlyBird: 'Завершення пільгової реєстрації' },
  tr: { women: 'kadınlar', limited: 'sınırlı kontenjan', rounds: (n) => `Tur sayısı: ${n}`, registerBy: 'Son kayıt tarihi', deadline: 'Son kayıt tarihi', earlyBird: 'Erken kayıt son tarihi' },
  uz: { women: 'ayollar', limited: 'o‘rinlar cheklangan', rounds: (n) => `Turlar soni: ${n}`, registerBy: 'Ro‘yxatdan o‘tish muddati', deadline: 'Ro‘yxatdan o‘tishning oxirgi kuni', earlyBird: 'Erta ro‘yxatdan o‘tishning oxirgi kuni' },
  zh: { women: '女子', limited: '名额有限', rounds: (n) => `轮数：${n}`, registerBy: '报名截止', deadline: '报名截止', earlyBird: '早鸟报名截止' },
};

export function offerRulesText(rules: OtbOfferRule[], lang: AppLang): string | null {
  const { women, limited: limitedLabel } = OTB_LABELS[lang] ?? OTB_LABELS.en;
  const plainTitles: string[] = [];
  const parts: string[] = [];
  for (const r of rules) {
    const womenMark = womenOnlyMark(r);
    let text: string;
    if (r.title) text = `${r.title}${r.min_elo !== null ? ` ≥ ${r.min_elo}` : ''}${womenMark ? ` (${women})` : ''}`;
    else if (r.min_elo !== null) text = `${womenMark ? `${women} ` : ''}Elo ≥ ${r.min_elo}`;
    else text = women;
    if (!r.limited && r.title && r.min_elo === null && !womenMark) {
      if (!plainTitles.includes(r.title)) plainTitles.push(r.title);
      continue;
    }
    const piece = r.limited ? `${text} (${r.note ?? limitedLabel})` : text;
    if (!parts.includes(piece)) parts.push(piece);
  }
  const all = [...(plainTitles.length ? [plainTitles.join(', ')] : []), ...parts];
  return all.length ? all.join(' · ') : null;
}

export function hasFeeDiscounts(t: OtbTournament): boolean {
  return t.offers.discount_categories.length > 0 || t.offers.discount_min_elo !== null;
}

export function isWomenOnly(t: OtbTournament): boolean {
  return t.eligibility.gender_restriction?.trim().toLowerCase() === 'women_only';
}

export function hasWomenPrizes(t: OtbTournament): boolean {
  const p = t.prizes_summary;
  return (
    p.has_women_prizes === true ||
    p.women_first_prize_amount !== null ||
    p.women_prizes_total_amount !== null ||
    p.women_itemized_amounts.length > 0
  );
}

/**
 * Το ποσό της ταξινόμησης «Υψηλότερα γυναικεία έπαθλα»: το 1ο (αλλιώς το σύνολο) των γυναικείων επάθλων· σε
 * τουρνουά μόνο για γυναίκες, το 1ο (αλλιώς το σύνολο) του ίδιου του τουρνουά.
 */
export function tournamentWomenPrizeEur(t: OtbTournament): number | null {
  const own = t.prizes_summary.women_first_prize_eur ?? t.prizes_summary.women_prizes_total_eur;
  if (own !== null) return own;
  return isWomenOnly(t) ? (tournamentFirstPrizeEur(t) ?? tournamentPrizeEur(t)) : null;
}

/** Έχει ο χρήστης προφίλ ή φίλτρα ομίλου, ώστε το παράβολο να υπολογίζεται «για εμένα»; */
export function hasPersonalFeeContext(
  f: Pick<OtbFilters, 'myElo' | 'myTitle' | 'isWoman' | 'ageGroup' | 'maxFeeEur'> & {
    myAge?: number | null;
    minPrizeEur?: number | null;
  },
): boolean {
  return (
    (f.myElo !== null && Number.isFinite(f.myElo)) ||
    (f.myAge !== null && f.myAge !== undefined && Number.isFinite(f.myAge)) ||
    f.myTitle !== null ||
    f.isWoman ||
    f.ageGroup !== 'all' ||
    (f.maxFeeEur !== null && Number.isFinite(f.maxFeeEur)) ||
    (f.minPrizeEur !== null && f.minPrizeEur !== undefined && Number.isFinite(f.minPrizeEur))
  );
}

/**
 * Οι κατηγορίες έκπτωσης παραβόλου (`offers.discount_categories` / `discount_min_elo`) που ταιριάζουν στον χρήστη,
 * χωρίς ποσό: νέοι / βετεράνοι από την ηλικία ή την ηλικιακή κατηγορία, γυναίκες, τιτλούχοι, υψηλό Elo (μόνο με ρητό όριο).
 */
export function myDiscountCategories(
  t: OtbTournament,
  f: Pick<OtbFilters, 'myElo' | 'myTitle' | 'isWoman' | 'ageGroup'> & { myAge?: number | null },
): string[] {
  const o = t.offers;
  const elo = f.myElo !== null && Number.isFinite(f.myElo) ? f.myElo : null;
  const age = f.myAge !== null && f.myAge !== undefined && Number.isFinite(f.myAge) ? f.myAge : null;
  const highElo = elo !== null && o.discount_min_elo !== null && elo >= o.discount_min_elo;
  const youth = (age !== null && age <= 20) || f.ageGroup === 'u12' || f.ageGroup === 'u16' || f.ageGroup === 'u18' || f.ageGroup === 'u20';
  const senior = (age !== null && age >= 50) || f.ageGroup === 's50' || f.ageGroup === 's65';
  const out = o.discount_categories.filter((c) => {
    switch (c.trim().toLowerCase()) {
      case 'youth':
        return youth;
      case 'senior':
        return senior;
      case 'women':
        return profileIsWoman(f);
      case 'titled':
        return f.myTitle !== null;
      case 'high_elo':
        return highElo;
      default:
        return false;
    }
  });
  if (highElo && !out.includes('high_elo')) out.push('high_elo');
  return out;
}

/** Το παράβολο που αφορά τον χρήστη (σε €). */
export interface OtbMyFee {
  /** general: γενικό εύρος (χωρίς προφίλ/φίλτρα ή χωρίς δικαίωμα συμμετοχής)· free: δωρεάν για εμένα· mine: οι όμιλοί μου */
  kind: 'general' | 'free' | 'mine';
  freeReason: OtbFreeReason | null;
  /** η δωρεάν συμμετοχή ισχύει για λίγες θέσεις (π.χ. «first 10»): πιθανή, όχι βέβαιη */
  freeLimited: boolean;
  freeNote: string | null;
  min: number | null;
  max: number | null;
  approximate: boolean;
  /** κατηγορίες έκπτωσης που μου ταιριάζουν (όχι ποσά) */
  discounts: string[];
  /** το γενικό εύρος του τουρνουά, για σύγκριση */
  general: ReturnType<typeof tournamentFeeRangeEur>;
}

export function myEntryFee(t: OtbTournament, f: OtbFilters): OtbMyFee {
  const general = tournamentFeeRangeEur(t);
  const base: OtbMyFee = {
    kind: 'general',
    freeReason: null,
    freeLimited: false,
    freeNote: null,
    min: general.min,
    max: general.max,
    approximate: general.approximate,
    discounts: [],
    general,
  };
  if (!hasPersonalFeeContext(f) || (isWomenOnly(t) && !profileIsWoman(f))) return base;
  const free = freeEntryMatch(t, f);
  if (free) {
    return { ...base, kind: 'free', freeReason: free.reason, freeLimited: free.limited, freeNote: free.note, min: 0, max: 0, approximate: false };
  }
  const discounts = myDiscountCategories(t, f);
  const sectionFilters =
    (f.myElo !== null && Number.isFinite(f.myElo)) ||
    (f.myAge !== null && Number.isFinite(f.myAge)) ||
    f.ageGroup !== 'all' ||
    (f.maxFeeEur !== null && Number.isFinite(f.maxFeeEur)) ||
    (f.minPrizeEur !== null && Number.isFinite(f.minPrizeEur));
  if (sectionFilters) {
    const vals: number[] = [];
    let approx = false;
    for (const s of matchingSectionsForUser(t, f)) {
      const fd = sectionFeeDisplay(s);
      // όπως στο γενικό εύρος: το 0 των δωρεάν τιτλούχων δεν είναι το παράβολο του ομίλου
      const own = [fd.eurMin, fd.eurMax].filter((v): v is number => v !== null && v > 0);
      vals.push(...own);
      if (own.length && fd.approximate) approx = true;
    }
    if (vals.length) return { ...base, kind: 'mine', min: Math.min(...vals), max: Math.max(...vals), approximate: approx, discounts };
  }
  return { ...base, discounts };
}

/** Η φθηνότερη έγκαιρη εγγραφή ισχύει ακόμη (ρητή προθεσμία σήμερα ή αργότερα· χωρίς ημερομηνία ή μόνο μήνα: όχι). */
export function earlyBirdActive(t: OtbTournament, today: string): boolean {
  const d = daysUntil(t.entry_fee_summary.early_bird_deadline, today);
  return d !== null && d >= 0;
}

/** Οι παροχές ενός τουρνουά για τον χρήστη και το σκορ της ταξινόμησης «Καλύτερες προσφορές για εμένα». */
export interface OtbMyOffers {
  freeStay: Exclude<OtbFreeReason, 'all'> | null;
  freeEntry: OtbFreeReason | null;
  /** προσωπικές εκπτώσεις παραβόλου (κενό όταν η συμμετοχή είναι ήδη δωρεάν) */
  discounts: string[];
  earlyBird: boolean;
  hotelForAll: boolean;
  /** τουλάχιστον μία προσωπική παροχή (διαμονή, συμμετοχή ή έκπτωση): αυτό ελέγχει το φίλτρο «Προσφορές για εμένα» */
  personal: boolean;
  score: number;
}

/**
 * Σκορ: δωρεάν διαμονή +4, δωρεάν συμμετοχή +3, προσωπική έκπτωση +2, ενεργό early-bird +1, έκπτωση ξενοδοχείου για
 * όλους +1. Η ίδια παροχή δεν μετρά δύο φορές: με δωρεάν συμμετοχή δεν μετρούν εκπτώσεις και early-bird, με δωρεάν
 * διαμονή δεν μετρά η έκπτωση ξενοδοχείου. Ένα τουρνουά μόνο για γυναίκες δεν δίνει τίποτα σε όποιον δεν είναι γυναίκα.
 */
export function myOffers(t: OtbTournament, f: OtbFilters, today: string): OtbMyOffers {
  if (isWomenOnly(t) && !profileIsWoman(f)) {
    return { freeStay: null, freeEntry: null, discounts: [], earlyBird: false, hotelForAll: false, personal: false, score: 0 };
  }
  const freeStay = freeAccommodationReason(t, f);
  const freeEntry = freeEntryReason(t, f);
  const discounts = freeEntry ? [] : myDiscountCategories(t, f);
  const earlyBird = !freeEntry && earlyBirdActive(t, today);
  const hotelForAll = !freeStay && t.offers.has_hotel_discounts_for_all === true;
  const score = (freeStay ? 4 : 0) + (freeEntry ? 3 : 0) + (discounts.length ? 2 : 0) + (earlyBird ? 1 : 0) + (hotelForAll ? 1 : 0);
  return { freeStay, freeEntry, discounts, earlyBird, hotelForAll, personal: Boolean(freeStay || freeEntry || discounts.length), score };
}

/**
 * Τι ζητούν οι προσφορές δωρεάν διαμονής του καταλόγου (για το tooltip όταν το προφίλ δεν ταιριάζει σε καμία): ο πιο
 * εύκολος κανόνας για κάθε τίτλο (ή χωρίς τίτλο, για όλους ή μόνο για γυναίκες)· στην ισοβαθμία αυτός χωρίς όριο θέσεων.
 */
export function freeAccommodationRequirements(tournaments: OtbTournament[]): OtbOfferRule[] {
  const easiest = new Map<string, OtbOfferRule>();
  const floor = (r: OtbOfferRule) => r.min_elo ?? Number.NEGATIVE_INFINITY;
  for (const t of tournaments) {
    for (const r of offerRulesFor(t.offers, 'free_accommodation')) {
      // WGM «μόνο γυναίκες» και WGM χωρίς τη σήμανση είναι ο ίδιος όρος: ένα κλειδί
      const key = `${r.title ?? ''}|${womenOnlyMark(r)}`;
      const cur = easiest.get(key);
      if (!cur || floor(r) < floor(cur) || (floor(r) === floor(cur) && cur.limited && !r.limited)) easiest.set(key, r);
    }
  }
  // τίτλοι (ανοιχτοί, μετά W), μετά Elo για όλους, μετά Elo γυναικών· ένας αριθμός ανά κλειδί
  const order = (r: OtbOfferRule) =>
    (r.title === null ? 100 : (OPEN_TITLE_RANK[r.title] ?? 10 + WOMEN_TITLE_RANK[r.title])) + (womenOnlyMark(r) ? 0.5 : 0);
  return [...easiest.values()].sort((a, b) => order(a) - order(b));
}

/** Τα προσωπικά φίλτρα που δείχνουν μετρητή «· N» (πόσα τουρνουά θα έβγαιναν αν τικαριστούν). */
export const PERSONAL_OFFER_KEYS = ['freeForMe', 'freeAccommodationForMe', 'offersForMe'] as const satisfies ReadonlyArray<keyof OtbFilters>;

export function personalOfferCounts(
  tournaments: OtbTournament[],
  filters: OtbFilters,
  favorites: ReadonlySet<string> = new Set(),
  today = localIsoDate(),
): Record<(typeof PERSONAL_OFFER_KEYS)[number], number> {
  const count = (key: (typeof PERSONAL_OFFER_KEYS)[number]) => filterOtbTournaments(tournaments, { ...filters, [key]: true }, favorites, today).length;
  return { freeForMe: count('freeForMe'), freeAccommodationForMe: count('freeAccommodationForMe'), offersForMe: count('offersForMe') };
}

/** Κλειδί της ταξινόμησης «Χαμηλότερο παράβολο»: με προφίλ, πρώτα τα δωρεάν για εμένα, μετά κατά το δικό μου παράβολο. */
function feeSortKey(t: OtbTournament, f: OtbFilters): [number, number] {
  if (!hasPersonalFeeContext(f)) return [0, tournamentFeeRangeEur(t).min ?? Number.POSITIVE_INFINITY];
  // μόνο για γυναίκες, χωρίς να είμαι: στο τέλος (δεν δικαιούμαι συμμετοχή)
  if (isWomenOnly(t) && !profileIsWoman(f)) return [2, Number.POSITIVE_INFINITY];
  const my = myEntryFee(t, f);
  if (my.kind === 'free') return [0, 0];
  return [1, my.min ?? Number.POSITIVE_INFINITY];
}

/** Πλήθος ημερών (μαζί η πρώτη και η τελευταία)· null χωρίς πλήρεις ημερομηνίες έναρξης και λήξης. */
export function tournamentDurationDays(t: OtbTournament): number | null {
  const s = /^(\d{4})-(\d{2})-(\d{2})/.exec(t.dates.start_date ?? '');
  const e = /^(\d{4})-(\d{2})-(\d{2})/.exec(t.dates.end_date ?? '');
  if (!s || !e) return null;
  const ms = Date.UTC(+e[1], +e[2] - 1, +e[3]) - Date.UTC(+s[1], +s[2] - 1, +s[3]);
  const days = Math.round(ms / 86_400_000) + 1;
  return days >= 1 ? days : null;
}

export function isShortEvent(t: OtbTournament, maxDays = 3): boolean {
  const d = tournamentDurationDays(t);
  return d !== null && d <= maxDays;
}

/** Η τοπική ημερομηνία «YYYY-MM-DD» (για προθεσμίες και ημερολόγιο). */
export function localIsoDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Ημέρες από το `today` ως την ημερομηνία (αρνητικές αν πέρασε)· null αν δεν είναι πλήρης ημερομηνία. */
export function daysUntil(iso: string | null, today: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  const n = /^(\d{4})-(\d{2})-(\d{2})/.exec(today);
  if (!d || !n) return null;
  return Math.round((Date.UTC(+d[1], +d[2] - 1, +d[3]) - Date.UTC(+n[1], +n[2] - 1, +n[3])) / 86_400_000);
}

/** Προθεσμίες που λήγουν μέσα στις επόμενες `withinDays` ημέρες (0 = σήμερα). */
export function upcomingDeadlines(
  t: OtbTournament,
  today: string,
  withinDays = 14,
): { registrationDays: number | null; earlyBirdDays: number | null } {
  const soon = (iso: string | null) => {
    const n = daysUntil(iso, today);
    return n !== null && n >= 0 && n <= withinDays ? n : null;
  };
  return {
    registrationDays: soon(t.eligibility.registration_deadline),
    earlyBirdDays: soon(t.entry_fee_summary.early_bird_deadline),
  };
}

// ---------------------------------------------------------------------------
// Ήπειροι (ίδια γεωγραφία με το `FIDE_FEDERATIONS` του ruruchess-otb-index: τα μέλη της Ευρωπαϊκής
// Σκακιστικής Ένωσης — TR, CY, IL, Καύκασος, RU — μετρούν ως Ευρώπη· Κεντρική Αμερική & Καραϊβική ως Β. Αμερική)

export type OtbContinent = 'EU' | 'NA' | 'SA' | 'AS' | 'AF' | 'OC';
export const OTB_CONTINENTS: readonly OtbContinent[] = ['EU', 'NA', 'SA', 'AS', 'AF', 'OC'];

const CONTINENT_COUNTRIES: Record<OtbContinent, string> = {
  EU:
    'AL AD AM AT AZ BY BE BA BG HR CY CZ DK GB EE FO FI FR GE DE GR GG HU IS IE IM IL IT JE XK LV LI LT LU ' +
    'MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH TR UA',
  NA: 'AG AW BS BB BZ BM VG CA KY CR CU DM DO SV GD GT HT HN JM MX CW NI PA PR KN LC VC TT US VI',
  SA: 'AR BO BR CL CO EC GY PY PE SR UY VE',
  AS:
    'AF BH BD BT BN KH CN TW HK IN ID IR IQ JP JO KZ KW KG LA LB MO MY MV MN MM NP OM PK PS PH QA SA SG ' +
    'KR LK SY TJ TH TL TM AE UZ VN YE',
  AF:
    'DZ AO BW BF BI CM CV CF TD KM CI CD DJ EG GQ ER SZ ET GA GM GH KE LS LR LY MG MW ML MR MU MA MZ NA NE ' +
    'NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW',
  OC: 'AU FJ GU NR NZ PW PG SB',
};

const COUNTRY_TO_CONTINENT = new Map<string, OtbContinent>(
  OTB_CONTINENTS.flatMap((c) => CONTINENT_COUNTRIES[c].split(' ').map((code) => [code, c] as const)),
);

export function countryContinent(code: string | null): OtbContinent | null {
  return code ? (COUNTRY_TO_CONTINENT.get(code.trim().toUpperCase()) ?? null) : null;
}

/**
 * Σύνοψη μιας επιλογής χωρών για κουμπί/chips: οι ήπειροι που επιλέχθηκαν ολόκληρες (όλες οι διαθέσιμες χώρες
 * τους) και οι υπόλοιπες μεμονωμένες χώρες.
 */
export function summarizeCountrySelection(
  selected: string[],
  available: string[],
): { continents: OtbContinent[]; countries: string[] } {
  const sel = new Set(selected);
  const continents = OTB_CONTINENTS.filter((c) => {
    const codes = available.filter((code) => countryContinent(code) === c);
    return codes.length > 0 && codes.every((code) => sel.has(code));
  });
  const covered = new Set(available.filter((code) => continents.includes(countryContinent(code)!)));
  return { continents, countries: selected.filter((code) => !covered.has(code)) };
}

export function countryCounts(tournaments: OtbTournament[]): Array<{ code: string; count: number }> {
  const map = new Map<string, number>();
  for (const t of tournaments) {
    const c = t.location.country_code;
    if (!c) continue;
    map.set(c, (map.get(c) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

/**
 * «YYYY-MM-DD» (και timestamps) → η ημερομηνία· «YYYY-MM» (μόνο μήνας, χωρίς επινοημένη μέρα) → η πρώτη ή η τελευταία
 * μέρα του μήνα, ώστε τα φίλτρα να βλέπουν όλο το διάστημα.
 */
function isoDateOnly(d: string | null, edge: 'start' | 'end' = 'start'): string | null {
  if (!d) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  const m = /^(\d{4})-(\d{2})$/.exec(d);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  if (edge === 'start') return `${m[1]}-${m[2]}-01`;
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}`;
}

function dateSortKey(d: string | null): string {
  return isoDateOnly(d) ?? '9999-99-99';
}

/** Έχει ήδη ολοκληρωθεί το τουρνουά (η τελευταία του ημέρα είναι πριν το `today`); */
export function isTournamentPast(t: OtbTournament, today = localIsoDate()): boolean {
  const endIso = isoDateOnly(t.dates.end_date, 'end') ?? isoDateOnly(t.dates.start_date, 'end');
  return Boolean(endIso && endIso < today);
}

/** Βρίσκεται σε εξέλιξη σήμερα (`start_date <= today <= end_date`); */
export function isTournamentOngoing(t: OtbTournament, today = localIsoDate()): boolean {
  const startIso = isoDateOnly(t.dates.start_date, 'start');
  const endIso = isoDateOnly(t.dates.end_date, 'end') ?? isoDateOnly(t.dates.start_date, 'end');
  return Boolean(startIso && endIso && startIso <= today && today <= endIso);
}

/**
 * Έχει ήδη ξεκινήσει το τουρνουά (`start_date <= today` για πλήρη ημερομηνία `YYYY-MM-DD`, ή έχει λήξει);
 * Τα τουρνουά μόνο με μήνα (`YYYY-MM`, π.χ. `2026-12`) μένουν ορατά μέχρι το τέλος του μήνα.
 */
export function isTournamentStarted(t: OtbTournament, today = localIsoDate()): boolean {
  if (isTournamentPast(t, today)) return true;
  const rawStart = t.dates.start_date?.trim() ?? '';
  if (/^\d{4}-\d{2}-\d{2}/.test(rawStart)) {
    return rawStart.slice(0, 10) <= today;
  }
  return false;
}

/**
 * Βασική προαναγγελία / σκελετική καταχώριση χωρίς παράβολα, έπαθλα, διαμονή ή προσφορές
 * (π.χ. καταχώριση FIDE Calendar όπου ο διοργανωτής δεν έχει ανεβάσει ακόμη αναλυτική προκήρυξη).
 */
export function isSkeletalTournament(t: OtbTournament): boolean {
  const fee = tournamentFeeRangeEur(t);
  if (fee.min !== null || fee.isFree) return false;
  if (cardPrizeSummary(t) !== null) return false;
  if (t.accommodation_summary?.trim()) return false;
  if (t.offers.has_accommodation_offers === true || t.offers.has_hotel_discounts_for_all === true) return false;
  if (t.offers.rules.length > 0 || t.offers.discount_categories.length > 0) return false;
  return true;
}

/**
 * Μετατρέπει ωμά εσωτερικά fragments του FIDE Calendar (`calendar_server.php?id=12345&preview=0`)
 * στην κανονική, πλήρη σελίδα της FIDE (`calendar.php?id=12345`) ώστε το άνοιγμα προκήρυξης
 * να μην εμφανίζει αμόρφο «σαν Word» κείμενο.
 */
export function normalizeBrochureUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.hostname.toLowerCase() === 'calendar.fide.com' && u.pathname.toLowerCase() === '/calendar_server.php') {
      const id = u.searchParams.get('id');
      if (id && /^\d+$/.test(id)) {
        return `https://calendar.fide.com/calendar.php?id=${id}`;
      }
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

export function filterOtbTournaments(
  tournaments: OtbTournament[],
  filters: OtbFilters,
  favorites: ReadonlySet<string> = new Set(),
  today = localIsoDate(),
): OtbTournament[] {
  const q = normalizeSearchText(filters.query.trim());
  const fromIso = isoDateOnly(filters.dateFrom.trim() || null);
  const toIso = isoDateOnly(filters.dateTo.trim() || null);
  const countries = new Set(filters.countries);

  const out = tournaments.filter((t) => {
    if (filters.openOnly && t.eligibility.open_to_public !== true) return false;
    if (countries.size && !countries.has(t.location.country_code ?? '')) return false;
    if (filters.timeControl !== 'all' && t.dates.time_control_category !== filters.timeControl) return false;
    if (filters.fideOnly && t.rating.fide_rated !== true) return false;
    if (filters.favoritesOnly && !favorites.has(t.id)) return false;
    if (filters.freeForMe && !freeEntryReason(t, filters)) return false;
    if (filters.freeAccommodationForMe && !freeAccommodationReason(t, filters)) return false;
    if (filters.offersForMe && !myOffers(t, filters, today).personal) return false;
    if (filters.hotelDiscountsForAll && t.offers.has_hotel_discounts_for_all !== true) return false;
    if (filters.feeDiscounts && !hasFeeDiscounts(t)) return false;
    if (filters.womenPrizes && !hasWomenPrizes(t) && !isWomenOnly(t)) return false;
    if (filters.normsOnly && t.rating.norms_possible !== true) return false;
    if (filters.eloCategoryPrizes && t.prizes_summary.has_elo_category_prizes !== true) return false;
    if (filters.shortOnly && !isShortEvent(t)) return false;

    // Χρονική περίοδος ταξιδιού (επικάλυψη με [dateFrom, dateTo])
    if (fromIso || toIso) {
      const startIso = isoDateOnly(t.dates.start_date);
      const endIso = isoDateOnly(t.dates.end_date, 'end') ?? isoDateOnly(t.dates.start_date, 'end');
      if (!startIso) return false;
      if (fromIso && endIso && endIso < fromIso) return false;
      if (toIso && startIso > toIso) return false;
    }

    // Ηλικιακός περιορισμός σε επίπεδο ολόκληρου τουρνουά
    const hasMyAge = filters.myAge !== null && Number.isFinite(filters.myAge);
    const hasAge = filters.ageGroup !== 'all';
    if ((hasMyAge || hasAge) && t.eligibility.age_restriction) {
      const rule = extractAgeRule(t.eligibility.age_restriction);
      if (hasMyAge && !ageRuleMatchesAge(rule, filters.myAge!)) return false;
      if (hasAge && !ageRuleMatchesGroup(rule, filters.ageGroup)) return false;
    }

    const hasElo = filters.myElo !== null && Number.isFinite(filters.myElo);
    const hasMaxFee = filters.maxFeeEur !== null && Number.isFinite(filters.maxFeeEur);
    const hasMinPrize = filters.minPrizeEur !== null && Number.isFinite(filters.minPrizeEur);

    if (hasElo || hasMaxFee || hasAge || hasMyAge || (hasMinPrize && hasSectionPrizeSplit(t))) {
      if (t.sections.length > 0) {
        // Απαιτείται τουλάχιστον ΕΝΑΣ κατάλληλος όμιλος (χωρίς παράλληλα U12/50+/Blitz side-events και με έπαθλα ≥ minPrizeEur)
        if (matchingSectionsForUser(t, filters).length === 0) {
          return false;
        }
      } else if (hasMaxFee) {
        const fee = tournamentFeeRangeEur(t);
        if (fee.min === null || fee.min > filters.maxFeeEur!) return false;
      }
    }

    if (hasMinPrize) {
      const prize = effectivePrizeEur(t, filters);
      if (prize === null || prize < filters.minPrizeEur!) return false;
    }

    if (q) {
      const hay = normalizeSearchText(
        [
          t.title,
          t.title_en ?? '',
          t.location.city ?? '',
          t.location.venue ?? '',
          t.location.country_code ?? '',
          t.location.country_code ? countryDisplayName(t.location.country_code, 'el') : '',
          t.location.country_code ? countryDisplayName(t.location.country_code, 'en') : '',
          ...t.sections.map((s) => s.name),
        ].join(' '),
      );
      if (!hay.includes(q)) return false;
    }

    return true;
  });

  const scores = filters.sort === 'bestOffers' ? new Map(out.map((t) => [t.id, myOffers(t, filters, today).score])) : null;
  out.sort((a, b) => {
    if (scores) {
      // σκορ προσφορών, μετά χαμηλότερο προσωπικό παράβολο, μετά μεγαλύτερα έπαθλα, μετά συντομότερα
      const sa = scores.get(a.id) ?? 0;
      const sb = scores.get(b.id) ?? 0;
      if (sb !== sa) return sb - sa;
      const [ta, fa] = feeSortKey(a, filters);
      const [tb, fb] = feeSortKey(b, filters);
      if (ta !== tb) return ta - tb;
      if (fa !== fb) return fa - fb;
      const pa = effectivePrizeEur(a, filters) ?? -1;
      const pb = effectivePrizeEur(b, filters) ?? -1;
      if (pb !== pa) return pb - pa;
    } else if (filters.sort === 'prizes') {
      const pa = effectivePrizeEur(a, filters) ?? -1;
      const pb = effectivePrizeEur(b, filters) ?? -1;
      if (pb !== pa) return pb - pa;
    } else if (filters.sort === 'firstPrize') {
      const pa = effectiveFirstPrizeEur(a, filters) ?? -1;
      const pb = effectiveFirstPrizeEur(b, filters) ?? -1;
      if (pb !== pa) return pb - pa;
    } else if (filters.sort === 'womenPrizes') {
      // με ποσό, μετά όσα έχουν γυναικεία έπαθλα (ή είναι μόνο για γυναίκες) χωρίς ποσό, μετά τα υπόλοιπα
      const key = (t: OtbTournament) => tournamentWomenPrizeEur(t) ?? (hasWomenPrizes(t) || isWomenOnly(t) ? -1 : -2);
      const pa = key(a);
      const pb = key(b);
      if (pb !== pa) return pb - pa;
    } else if (filters.sort === 'fee') {
      const [ta, fa] = feeSortKey(a, filters);
      const [tb, fb] = feeSortKey(b, filters);
      if (ta !== tb) return ta - tb;
      if (fa !== fb) return fa - fb;
    }
    const da = dateSortKey(a.dates.start_date);
    const db = dateSortKey(b.dates.start_date);
    if (da !== db) return da.localeCompare(db);
    return a.title.localeCompare(b.title);
  });

  return out;
}

// ---------------------------------------------------------------------------
// GitHub Issue URLs (Report Error / Suggest Tournament)

export function buildReportErrorUrl(t: OtbTournament, repo = OTB_INDEX_REPO): string {
  const params = new URLSearchParams({
    title: `[Data Error] ${t.title.slice(0, 80)}`,
    labels: 'data-error',
    body: [
      `Tournament ID: \`${t.id}\``,
      `Title: ${t.title}`,
      t.links.official_source_url ? `Source: ${t.links.official_source_url}` : null,
      '',
      'What needs to be corrected:',
      '- ',
    ]
      .filter((line): line is string => line !== null)
      .join('\n'),
  });
  return `https://github.com/${repo}/issues/new?${params.toString()}`;
}

export function buildTranslateUrl(sourceUrl: string, targetLang: AppLang): string | null {
  if (!isSafeHttpUrl(sourceUrl)) return null;
  const params = new URLSearchParams({
    sl: 'auto',
    tl: googleTranslateCode(targetLang),
    u: sourceUrl.trim(),
  });
  return `https://translate.google.com/translate?${params.toString()}`;
}

export function buildTournamentTranslateUrl(t: OtbTournament, targetLang: AppLang): string | null {
  const isDocUrl = (u: string | null) => Boolean(u && /\.(pdf|docx?)(\?|#|$)/i.test(u));
  const sourceUrl = normalizeBrochureUrl(t.links.official_source_url);
  const brochureUrl = normalizeBrochureUrl(t.links.brochure_url);
  // Το Google Translate web proxy δουλεύει σε HTML σελίδες· προτιμάμε HTML πηγή αντί για raw PDF
  const htmlCandidate =
    (!isDocUrl(sourceUrl) && sourceUrl) ||
    (!isDocUrl(brochureUrl) && brochureUrl) ||
    null;
  if (htmlCandidate) return buildTranslateUrl(htmlCandidate, targetLang);

  // Αν υπάρχει μόνο PDF, μεταφράζουμε απευθείας τα βασικά κείμενα της προκήρυξης
  const snippet = [
    t.title,
    t.accommodation_summary,
    t.location.transit_note,
    t.entry_fee_summary.titled_conditions,
    t.entry_fee_summary.original_text,
    t.prizes_summary.original_text,
  ]
    .filter((s): s is string => Boolean(s && s.trim()))
    .join('\n\n')
    .slice(0, 1500);

  if (snippet) {
    const params = new URLSearchParams({
      sl: 'auto',
      tl: googleTranslateCode(targetLang),
      text: snippet,
      op: 'translate',
    });
    return `https://translate.google.com/?${params.toString()}`;
  }
  return t.links.brochure_url ? buildTranslateUrl(t.links.brochure_url, targetLang) : null;
}

export function buildChessResultsParticipantsUrl(t: OtbTournament): string {
  if (t.links.live_list_url && /(?:^|\.)chess-results\.com$/i.test(new URL(t.links.live_list_url).hostname)) {
    return t.links.live_list_url;
  }
  const cleanTitle = (t.title_en || t.title)
    .replace(/[|()[\]«»"„“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const terms = [cleanTitle, t.location.city ?? ''].filter(Boolean).join(' ').trim();
  const params = new URLSearchParams({
    q: `site:chess-results.com ${terms}`,
  });
  return `https://www.google.com/search?${params.toString()}`;
}

export function buildSuggestTournamentUrl(repo = OTB_INDEX_REPO): string {
  const params = new URLSearchParams({
    title: '[Suggest Tournament] ',
    labels: 'tournament-suggestion',
    body: [
      'Official brochure or organizer URL (federation/club/tournament website):',
      '- URL: ',
      '- Country: ',
      '- Notes (optional): ',
    ].join('\n'),
  });
  return `https://github.com/${repo}/issues/new?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Ημερολόγιο .ics (RFC 5545, χωρίς βιβλιοθήκες)

function icsEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Γραμμές έως 75 bytes UTF-8· οι συνέχειες ξεκινούν με κενό (χωρίς να κόβεται χαρακτήρας στη μέση). */
function icsFold(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) {
      parts.push(cur);
      cur = '';
      bytes = 0;
      limit = 74;
    }
    cur += ch;
    bytes += b;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

function icsDate(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

function icsNextDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)!;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1));
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * Το τουρνουά ως ολοήμερο γεγονός (ημερομηνίες, χώρος/πόλη, σύνδεσμος) και, όταν υπάρχουν, οι προθεσμίες
 * εγγραφής / early-bird ως χωριστά γεγονότα με υπενθύμιση 2 ημέρες πριν. null χωρίς πλήρη ημερομηνία έναρξης.
 */
export function buildTournamentIcs(t: OtbTournament, opts: { lang: AppLang; now?: Date }): string | null {
  const startIso = t.dates.start_date;
  const start = startIso ? icsDate(startIso) : null;
  if (!startIso || !start) return null;
  const labels = OTB_LABELS[opts.lang] ?? OTB_LABELS.en;
  const endIso = t.dates.end_date && icsDate(t.dates.end_date) && t.dates.end_date >= startIso ? t.dates.end_date : startIso;
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const url = t.links.brochure_url ?? t.links.official_source_url ?? t.links.registration_url;
  const country = t.location.country_code ? countryDisplayName(t.location.country_code, opts.lang) : null;
  const location = [t.location.venue, t.location.city, country].filter(Boolean).join(', ');
  const uid = t.id.replace(/[^A-Za-z0-9._-]/g, '-');

  const desc = [
    formatTimeControlShort(t.dates),
    t.dates.rounds ? labels.rounds(t.dates.rounds) : null,
    t.eligibility.registration_deadline
      ? `${labels.registerBy} ${t.eligibility.registration_deadline}`
      : null,
    url,
  ]
    .filter(Boolean)
    .join('\n');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ruru Chess//OTB Tournaments//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}@otb.ruruchess`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${icsNextDay(endIso)}`,
    `SUMMARY:${icsEscape(t.title)}`,
    location ? `LOCATION:${icsEscape(location)}` : null,
    url ? `URL:${url}` : null,
    desc ? `DESCRIPTION:${icsEscape(desc)}` : null,
    'END:VEVENT',
  ];

  const deadlines: Array<[string | null, string, string]> = [
    [t.eligibility.registration_deadline, 'deadline', labels.deadline],
    [t.entry_fee_summary.early_bird_deadline, 'earlybird', labels.earlyBird],
  ];
  const seen = new Set<string>();
  for (const [iso, kind, label] of deadlines) {
    const day = iso && icsDate(iso);
    if (!day || day > start || seen.has(day)) continue;
    seen.add(day);
    const summary = `${label}: ${t.title}`;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}-${kind}@otb.ruruchess`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`,
      `DTEND;VALUE=DATE:${icsNextDay(iso!)}`,
      `SUMMARY:${icsEscape(summary)}`,
      url ? `URL:${url}` : null,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${icsEscape(summary)}`,
      'TRIGGER:-P2D',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.filter((l): l is string => l !== null).map(icsFold).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------
// Αντικειμενικά στατιστικά λίστας συμμετεχόντων (.xlsx — χωρίς υποθέσεις νορμών)

const TRACKED_TITLES: ReadonlyArray<keyof XlsxTitleCounts> = ['GM', 'IM', 'FM', 'WGM', 'WIM', 'CM', 'WFM', 'WCM'];

export function computeFieldStats(players: XlsxPlayer[]): XlsxFieldStats {
  const titles: XlsxTitleCounts = { GM: 0, IM: 0, FM: 0, WGM: 0, WIM: 0, CM: 0, WFM: 0, WCM: 0 };
  const rated: number[] = [];
  const feds = new Set<string>();

  for (const p of players) {
    const t = p.title.trim().toUpperCase() as keyof XlsxTitleCounts;
    if (TRACKED_TITLES.includes(t)) titles[t]++;
    if (p.rating !== null && p.rating > 0) rated.push(p.rating);
    const fed = p.fed.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(fed)) feds.add(fed);
  }

  rated.sort((a, b) => b - a);
  const avgElo = rated.length ? Math.round(rated.reduce((s, n) => s + n, 0) / rated.length) : null;
  const top10 = rated.slice(0, 10);
  const top10AvgElo = top10.length ? Math.round(top10.reduce((s, n) => s + n, 0) / top10.length) : null;

  return {
    totalPlayers: players.length,
    ratedPlayers: rated.length,
    avgElo,
    top10AvgElo,
    titles,
    federations: feds.size,
  };
}
