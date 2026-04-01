// Product catalog — maps simulator IDs to human-readable names
export const PRODUCT_CATALOG: Record<string, { name: string; emoji: string }> = {
  'prod_sneakers_pro':    { name: 'Pro Sneakers X1',     emoji: '👟' },
  'prod_wireless_buds':   { name: 'Wireless Earbuds V2', emoji: '🎧' },
  'prod_yoga_mat':        { name: 'Premium Yoga Mat',    emoji: '🧘' },
  'prod_protein_shake':   { name: 'Whey Protein 5lb',    emoji: '💪' },
  'prod_laptop_stand':    { name: 'Aluminium Lap Stand', emoji: '💻' },
  'prod_water_bottle':    { name: 'Insulated Bottle',    emoji: '🧴' },
  'prod_resistance_band': { name: 'Resistance Band Set', emoji: '🏋️' },
  'prod_foam_roller':     { name: 'Deep Tissue Roller',  emoji: '🔵' },
  'prod_running_shorts':  { name: 'Performance Shorts',  emoji: '🩳' },
  'prod_smart_watch':     { name: 'FitTrack Watch',      emoji: '⌚' },
  // Legacy test data fallbacks
  'p1':                   { name: 'Alpha Running Shoes', emoji: '👟' },
  'p2':                   { name: 'Sport Water Bottle',  emoji: '🧴' },
  'p3':                   { name: 'Training Gloves',     emoji: '🧤' },
};

export function productName(id: string | null): string {
  if (!id) return '';
  return PRODUCT_CATALOG[id]?.name ?? id.replace(/^prod_/, '').replace(/_/g, ' ');
}

export function productEmoji(id: string | null): string {
  if (!id) return '📦';
  return PRODUCT_CATALOG[id]?.emoji ?? '📦';
}

export function formatCurrency(value: number | string): string {
  const num = typeof value === 'string' ? parseFloat(value) : value;
  if (num >= 1_000_000) return '$' + (num / 1_000_000).toFixed(1) + 'M';
  if (num >= 1_000) return '$' + (num / 1_000).toFixed(1) + 'K';
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD',
    minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(num);
}

export function formatNumber(value: number): string {
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + 'M';
  if (value >= 1_000) return (value / 1_000).toFixed(1) + 'K';
  return value.toLocaleString();
}

export function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  if (diff < 0) return 'just now';
  const seconds = Math.floor(diff / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Generate plausible 7-point sparkline from weekly total + today's value */
export function generateSparkData(weekTotal: number, todayVal: number, seed: number): number[] {
  let s = Math.abs(seed) + 1;
  const rand = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };

  if (weekTotal === 0 && todayVal === 0) return [0, 0, 0, 0, 0, 0, 0];

  const total = Math.max(weekTotal, todayVal);
  const avg = total / 7;

  return Array.from({ length: 7 }, (_, i) => {
    if (i === 6) return todayVal || avg;
    const progress = i / 6;
    const base = avg * (0.65 + progress * 0.5);
    const noise = (rand() - 0.5) * avg * 0.35;
    return Math.max(0, base + noise);
  });
}
