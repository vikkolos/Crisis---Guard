import React from 'react';
import { motion } from 'framer-motion';

export default function StatCard({ label, value, icon, color = '#3b82f6', sub, animate = false }) {
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
      className="rounded-xl p-4 flex items-center gap-4"
      style={{ background: '#1a2235', border: `1px solid ${color}30` }}>
      <div className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl shrink-0"
        style={{ background: `${color}15` }}>
        {icon}
      </div>
      <div>
        <div className="text-xs text-slate-400 uppercase tracking-wider mb-0.5">{label}</div>
        <div className="text-2xl font-bold" style={{ color, fontFamily: 'Space Grotesk' }}>
          {animate ? (
            <motion.span key={value} initial={{ scale: 1.3, color: '#ffffff' }} animate={{ scale: 1, color }}>
              {value}
            </motion.span>
          ) : value}
        </div>
        {sub && <div className="text-xs text-slate-500 mt-0.5">{sub}</div>}
      </div>
    </motion.div>
  );
}
