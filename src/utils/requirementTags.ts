import { VisaApplication, VisaRequirementTag, VisaType, RequirementTagColor } from '../types';

export interface RequirementTagThemeConfig {
  id: RequirementTagColor;
  label: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
  dotColor: string;
  cardBg: string;
  cardBorder: string;
  iconColor: string;
}

export const REQUIREMENT_TAG_THEMES: Record<RequirementTagColor, RequirementTagThemeConfig> = {
  amber: {
    id: 'amber',
    label: 'Amber Warning',
    badgeBg: 'bg-amber-50',
    badgeText: 'text-amber-800',
    badgeBorder: 'border-amber-300',
    dotColor: 'bg-amber-500',
    cardBg: 'bg-amber-50/70',
    cardBorder: 'border-amber-200',
    iconColor: 'text-amber-600',
  },
  rose: {
    id: 'rose',
    label: 'Rose Critical',
    badgeBg: 'bg-rose-50',
    badgeText: 'text-rose-800',
    badgeBorder: 'border-rose-300',
    dotColor: 'bg-rose-500',
    cardBg: 'bg-rose-50/70',
    cardBorder: 'border-rose-200',
    iconColor: 'text-rose-600',
  },
  sky: {
    id: 'sky',
    label: 'Sky Info',
    badgeBg: 'bg-sky-50',
    badgeText: 'text-sky-800',
    badgeBorder: 'border-sky-300',
    dotColor: 'bg-sky-500',
    cardBg: 'bg-sky-50/70',
    cardBorder: 'border-sky-200',
    iconColor: 'text-sky-600',
  },
  violet: {
    id: 'violet',
    label: 'Violet Special',
    badgeBg: 'bg-violet-50',
    badgeText: 'text-violet-800',
    badgeBorder: 'border-violet-300',
    dotColor: 'bg-violet-500',
    cardBg: 'bg-violet-50/70',
    cardBorder: 'border-violet-200',
    iconColor: 'text-violet-600',
  },
  emerald: {
    id: 'emerald',
    label: 'Emerald Notice',
    badgeBg: 'bg-emerald-50',
    badgeText: 'text-emerald-800',
    badgeBorder: 'border-emerald-300',
    dotColor: 'bg-emerald-500',
    cardBg: 'bg-emerald-50/70',
    cardBorder: 'border-emerald-200',
    iconColor: 'text-emerald-600',
  },
};

export function getRequirementTagTheme(color?: RequirementTagColor | string): RequirementTagThemeConfig {
  if (color && color in REQUIREMENT_TAG_THEMES) {
    return REQUIREMENT_TAG_THEMES[color as RequirementTagColor];
  }
  return REQUIREMENT_TAG_THEMES.amber;
}

/**
 * Evaluates all active custom reminder tag rules against a given application
 * (or country + visa_type_id/visa_type_name pair) and returns matching rules.
 */
export function getMatchingRequirementTags(
  target: {
    country?: string | null;
    visa_type_id?: number | null;
    visa_type_name?: string | null;
  },
  rules: VisaRequirementTag[],
  visaTypes: VisaType[] = []
): VisaRequirementTag[] {
  if (!Array.isArray(rules) || rules.length === 0) return [];

  const targetCountry = String(target.country || '').trim().toLowerCase();
  const targetVisaId = Number(target.visa_type_id) || 0;
  const resolvedVisaName = (
    target.visa_type_name ||
    visaTypes.find((v) => Number(v.id) === targetVisaId)?.name ||
    ''
  )
    .trim()
    .toLowerCase();

  return rules.filter((rule) => {
    if (Number(rule.is_active) !== 1) return false;

    // 1. Check Country condition (empty array = applies to all countries)
    const ruleCountries = Array.isArray(rule.countries)
      ? rule.countries.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
      : [];
    if (ruleCountries.length > 0) {
      if (!targetCountry) return false;
      const countryMatched = ruleCountries.some(
        (rc) => rc === targetCountry || targetCountry.includes(rc) || rc.includes(targetCountry)
      );
      if (!countryMatched) return false;
    }

    // 2. Check Visa Category condition (empty visa_type_ids AND empty visa_keywords = applies to all visa categories)
    const ruleVisaIds = Array.isArray(rule.visa_type_ids)
      ? rule.visa_type_ids.map((n) => Number(n)).filter((n) => n > 0)
      : [];
    const ruleKeywords = Array.isArray(rule.visa_keywords)
      ? rule.visa_keywords.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
      : [];

    if (ruleVisaIds.length === 0 && ruleKeywords.length === 0) {
      return true;
    }

    let visaMatched = false;

    if (targetVisaId > 0 && ruleVisaIds.includes(targetVisaId)) {
      visaMatched = true;
    }

    if (!visaMatched && resolvedVisaName && ruleKeywords.length > 0) {
      visaMatched = ruleKeywords.some((kw) => {
        // Match exact token or substring (e.g. "s1", "s2" in "S1/S2 - Private & Family Visit Visa" or "S1 Visa")
        const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const tokenRegex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
        return tokenRegex.test(resolvedVisaName) || resolvedVisaName.includes(kw);
      });
    }

    return visaMatched;
  });
}

/**
 * Formats a human-readable summary of a rule's trigger conditions
 * (e.g., "Yemen • S1, S2 Visa")
 */
export function formatRuleConditionsSummary(
  rule: VisaRequirementTag,
  visaTypes: VisaType[] = []
): { countrySummary: string; visaSummary: string } {
  const countries = Array.isArray(rule.countries) ? rule.countries.filter(Boolean) : [];
  const countrySummary = countries.length > 0 ? countries.join(', ') : 'All Nationalities';

  const visaLabels: string[] = [];
  if (Array.isArray(rule.visa_type_ids) && rule.visa_type_ids.length > 0) {
    for (const id of rule.visa_type_ids) {
      const vt = visaTypes.find((v) => Number(v.id) === Number(id));
      if (vt) visaLabels.push(vt.name);
    }
  }
  if (Array.isArray(rule.visa_keywords) && rule.visa_keywords.length > 0) {
    for (const kw of rule.visa_keywords) {
      const clean = String(kw || '').trim();
      if (clean && !visaLabels.some((lbl) => lbl.toLowerCase().includes(clean.toLowerCase()))) {
        visaLabels.push(clean.toUpperCase());
      }
    }
  }

  const visaSummary = visaLabels.length > 0 ? visaLabels.join(', ') : 'All Visa Categories';
  return { countrySummary, visaSummary };
}
