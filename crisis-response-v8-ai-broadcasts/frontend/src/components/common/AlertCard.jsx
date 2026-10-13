import React from 'react';
import { motion } from 'framer-motion';
import { MapPin, Clock, User } from 'lucide-react';
import { timeAgo, getAlertIcon, SEVERITY_CONFIG, STATUS_CONFIG } from '../../utils/helpers';

export default function AlertCard({ alert, onClick, compact = false }) {
  const severity = SEVERITY_CONFIG[alert.severity] || SEVERITY_CONFIG.low;
  const status = STATUS_CONFIG[alert.status] || STATUS_CONFIG.active;
  const icon = getAlertIcon(alert.type);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      onClick={() => onClick?.(alert)}
      className={`alert-card ${alert.severity} p-4 ${compact ? 'py-3' : ''}`}
      style={alert.severity === 'critical' && alert.status === 'active'
        ? { animation: 'criticalPulse 2s ease-in-out infinite' } : {}}>

      <div className="flex items-start gap-3">
        {/* Icon */}
        <div className="w-10 h-10 rounded-xl flex items-center justify-center text-xl shrink-0"
          style={{ background: severity.bg, border: `1px solid ${severity.color}30` }}>
          {icon}
        </div>

        <div className="flex-1 min-w-0">
          {/* Header */}
          <div className="flex items-start justify-between gap-2 mb-1">
            <h3 className="font-semibold text-white text-sm leading-tight truncate">{alert.title}</h3>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${severity.cls}`}>
                {severity.label}
              </span>
            </div>
          </div>

          {/* Location */}
          <div className="flex items-center gap-1 text-xs text-slate-400 mb-2">
            <MapPin size={11} />
            <span className="truncate">{alert.location}</span>
            {alert.floor !== undefined && <span className="text-slate-600">· Floor {alert.floor}</span>}
          </div>

          {!compact && alert.description && (
            <p className="text-xs text-slate-500 mb-2 line-clamp-2">{alert.description}</p>
          )}

          {/* Footer */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1 text-xs" style={{ color: status.color }}>
                {status.icon} {status.label}
              </span>
              <span className="flex items-center gap-1 text-xs text-slate-500">
                <Clock size={10} /> {timeAgo(alert.created_at)}
              </span>
            </div>
            {alert.triggered_by_name && (
              <span className="flex items-center gap-1 text-xs text-slate-600">
                <User size={10} /> {alert.triggered_by_name}
              </span>
            )}
          </div>
        </div>
      </div>
    </motion.div>
  );
}
