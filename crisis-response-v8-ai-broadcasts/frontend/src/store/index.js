import { create } from 'zustand';

export const useAuthStore = create((set) => ({
  user: null,
  token: localStorage.getItem('crisisToken'),
  isAuthenticated: !!localStorage.getItem('crisisToken'),
  
  login: (user, token) => {
    localStorage.setItem('crisisToken', token);
    set({ user, token, isAuthenticated: true });
  },
  
  logout: () => {
    localStorage.removeItem('crisisToken');
    set({ user: null, token: null, isAuthenticated: false });
  },
  
  setUser: (user) => set({ user }),
}));

export const useAlertStore = create((set, get) => ({
  alerts: [],
  activeAlert: null,
  stats: null,
  unreadCount: 0,
  
  setAlerts: (alerts) => set({ alerts }),
  
  addAlert: (alert) => set((state) => ({
    alerts: [alert, ...state.alerts.filter(a => a.id !== alert.id)],
    unreadCount: state.unreadCount + 1,
  })),
  
  updateAlert: (updated) => set((state) => ({
    alerts: state.alerts.map(a => a.id === updated.id ? { ...a, ...updated } : a),
    activeAlert: state.activeAlert?.id === updated.id ? { ...state.activeAlert, ...updated } : state.activeAlert,
  })),
  
  setActiveAlert: (alert) => set({ activeAlert: alert }),
  
  setStats: (stats) => set({ stats }),
  
  clearUnread: () => set({ unreadCount: 0 }),
}));

export const useSocketStore = create((set) => ({
  socket: null,
  connected: false,
  
  setSocket: (socket) => set({ socket }),
  setConnected: (connected) => set({ connected }),
}));

export const useSensorStore = create((set) => ({
  sensors: [],
  setSensors: (sensors) => set({ sensors }),
  updateSensor: (updated) => set((state) => ({
    sensors: state.sensors.map(s => s.id === updated.id ? { ...s, ...updated } : s),
  })),
}));

export const useSimulationStore = create((set) => ({
  autoSimulation: false,
  simulationLog: [],
  
  setAutoSimulation: (active) => set({ autoSimulation: active }),
  addLog: (entry) => set((state) => ({
    simulationLog: [{ ...entry, id: Date.now(), timestamp: new Date() }, ...state.simulationLog].slice(0, 50),
  })),
}));
