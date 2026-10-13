import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  timeout: 60000,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('crisisToken');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res.data,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('crisisToken');
      window.location.href = '/login';
    }
    return Promise.reject(err.response?.data || err);
  }
);

export const authApi = {
  login: (email, password) => api.post('/auth/login', { email, password }),
  register: (data) => api.post('/auth/register', data),
  me: () => api.get('/auth/me'),
  users: () => api.get('/auth/users'),
  updatePhone: (phone, sms_opt_in) => api.patch('/auth/me/phone', { phone, sms_opt_in }),
};

export const alertApi = {
  list: (params) => api.get('/alerts', { params }),
  get: (id) => api.get(`/alerts/${id}`),
  create: (data) => api.post('/alerts', data),
  updateStatus: (id, status, message) => api.patch(`/alerts/${id}/status`, { status, message }),
  addResponder: (id, userId, eta) => api.post(`/alerts/${id}/responders`, { user_id: userId, eta_minutes: eta }),
  addUpdate: (id, data) => api.post(`/alerts/${id}/updates`, data),
  stats: () => api.get('/alerts/meta/stats'),
  broadcast: (data) => api.post('/alerts/broadcast', data),
  broadcastHistory: () => api.get('/alerts/broadcasts/history'),
};

export const sensorApi = {
  list: () => api.get('/sensors'),
  get: (id) => api.get(`/sensors/${id}`),
  venueMap: (floor) => api.get('/sensors/venue/map', { params: { floor } }),
  notifications: () => api.get('/sensors/notifications/all'),
};

export const simulationApi = {
  config: () => api.get('/simulation/config'),
  trigger: (type, location) => api.post('/simulation/trigger', { type, location }),
  startAuto: () => api.post('/simulation/auto/start'),
  stopAuto: () => api.post('/simulation/auto/stop'),
  scenario: (name) => api.post(`/simulation/scenario/${name}`),
};

export const voiceApi = {
  classify: (data) => api.post('/voice/classify', data),
  triggers: () => api.get('/voice/triggers'),
};

export const evacuationApi = {
  analyzeBlueprint: (imageBase64, mediaType) =>
    api.post('/evacuation/analyze-blueprint', { imageBase64, mediaType }),
  getRoute:     (data) => api.post('/evacuation/route', data),
  // Returns { notInBlueprint: true, message, knownRooms } when room not in blueprint
  getRoomRoute: (data) => api.post('/evacuation/room-route', data),
  // NEW: real Dijkstra pathfinding with SVG overlay
  // Returns { pathNodeIds, svgOverlay, steps, exitLabel, totalDist, source:'dijkstra+ai' }
  pathfind:     (data) => api.post('/evacuation/pathfind', data),
  // AI-generated personalized evacuation instructions for a specific guest room
  // Called when guest receives a broadcast and requests their personal evacuation plan
  getGuestInstructions: (data) => api.post('/evacuation/guest-instructions', data),
};

export default api;
