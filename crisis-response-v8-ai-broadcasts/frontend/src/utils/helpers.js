import { formatDistanceToNow, format, parseISO } from 'date-fns';

export const ALERT_ICONS = {
  fire: '🔥', medical: '🏥', security: '🔒', panic: '🆘',
  flood: '💧', gas: '☣️', power: '⚡', evacuation: '🚪',
  intruder: '🚨', accident: '⛑️', other: '⚠️',
};

export const SEVERITY_CONFIG = {
  critical: { color: '#ef4444', bg: 'rgba(239,68,68,0.1)',  label: 'CRITICAL', cls: 'badge-critical' },
  high:     { color: '#f59e0b', bg: 'rgba(245,158,11,0.1)', label: 'HIGH',     cls: 'badge-high' },
  medium:   { color: '#3b82f6', bg: 'rgba(59,130,246,0.1)', label: 'MEDIUM',   cls: 'badge-medium' },
  low:      { color: '#10b981', bg: 'rgba(16,185,129,0.1)', label: 'LOW',      cls: 'badge-low' },
};

export const STATUS_CONFIG = {
  active:       { color: '#ef4444', label: 'Active',       icon: '🔴' },
  acknowledged: { color: '#f59e0b', label: 'Acknowledged', icon: '🟡' },
  responding:   { color: '#3b82f6', label: 'Responding',   icon: '🔵' },
  resolved:     { color: '#10b981', label: 'Resolved',     icon: '✅' },
  false_alarm:  { color: '#64748b', label: 'False Alarm',  icon: '⚪' },
};

export const TYPE_LABELS = {
  fire: 'Fire', medical: 'Medical', security: 'Security', panic: 'Panic',
  flood: 'Flood', gas: 'Gas Leak', power: 'Power', evacuation: 'Evacuation',
  intruder: 'Intruder', accident: 'Accident', other: 'Other',
};

/**
 * Parse a date string safely.
 * SQLite stores UTC without the trailing 'Z', so we append it if missing.
 */
function parseDate(date) {
  if (!date) return new Date();
  if (date instanceof Date) return date;
  // SQLite format: "2024-01-15 14:32:00" — needs to be treated as UTC
  const str = String(date);
  // If it looks like "YYYY-MM-DD HH:MM:SS" with no timezone indicator, append Z
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str) && !str.endsWith('Z') && !str.includes('+')) {
    return new Date(str.replace(' ', 'T') + 'Z');
  }
  return new Date(str);
}

export function timeAgo(date) {
  try {
    return formatDistanceToNow(parseDate(date), { addSuffix: true });
  } catch {
    return 'just now';
  }
}

export function formatTime(date) {
  try {
    return format(parseDate(date), 'HH:mm:ss');
  } catch {
    return '--:--';
  }
}

export function formatDateTime(date) {
  try {
    return format(parseDate(date), 'MMM d, HH:mm');
  } catch {
    return 'Unknown';
  }
}

export function getSeverityClass(severity) {
  return SEVERITY_CONFIG[severity]?.cls || 'badge-low';
}

export function getAlertIcon(type) {
  return ALERT_ICONS[type] || '⚠️';
}

export function classNames(...args) {
  return args.filter(Boolean).join(' ');
}

export const DEMO_ACCOUNTS = [
  { label: 'Guest',      email: 'guest1@hotel.com',      desc: 'Room 208 — SOS & Emergency features' },
  { label: 'Staff',      email: 'staff1@hotel.com',      desc: 'Mike Rodriguez — Field responder' },
  { label: 'Dispatcher', email: 'dispatcher@hotel.com',  desc: 'Sarah Chen — Crisis coordinator' },
  { label: 'Admin',      email: 'admin@hotel.com',       desc: 'Full system access + simulation' },
];
