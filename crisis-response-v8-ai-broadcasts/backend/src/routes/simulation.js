const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const { triggerSimulatedAlert, startAutoSimulation, stopAutoSimulation, ALERT_TYPES, LOCATIONS } = require('../simulation/engine');

// Get available alert types and locations for simulation
router.get('/config', authMiddleware, (req, res) => {
  res.json({ alertTypes: ALERT_TYPES, locations: LOCATIONS });
});

// Manually trigger a simulated alert
router.post('/trigger', authMiddleware, (req, res) => {
  const { type, location } = req.body;
  const loc = location ? LOCATIONS.find(l => l.location === location) : null;
  
  try {
    const alert = triggerSimulatedAlert(type || 'fire', loc);
    res.json({ success: true, alert, message: `Simulated ${type} alert triggered` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start/stop auto simulation
router.post('/auto/start', authMiddleware, (req, res) => {
  startAutoSimulation();
  res.json({ success: true, message: 'Auto-simulation started' });
});

router.post('/auto/stop', authMiddleware, (req, res) => {
  stopAutoSimulation();
  res.json({ success: true, message: 'Auto-simulation stopped' });
});

// Simulate a specific scenario
router.post('/scenario/:name', authMiddleware, (req, res) => {
  const scenarios = {
    'mass_casualty': ['medical', 'panic', 'evacuation'],
    'fire_emergency': ['fire', 'evacuation', 'panic'],
    'security_incident': ['security', 'intruder', 'panic'],
    'infrastructure': ['power', 'flood', 'gas'],
  };

  const types = scenarios[req.params.name];
  if (!types) return res.status(404).json({ error: 'Scenario not found' });

  const alerts = [];
  types.forEach((type, i) => {
    setTimeout(() => {
      const alert = triggerSimulatedAlert(type);
      alerts.push(alert);
    }, i * 3000);
  });

  res.json({ success: true, message: `Scenario '${req.params.name}' started`, scenario: req.params.name });
});

module.exports = router;
