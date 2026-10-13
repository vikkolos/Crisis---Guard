#!/bin/bash

echo ""
echo "╔══════════════════════════════════════════╗"
echo "║  🚨 CrisisGuard — Rapid Response System  ║"
echo "╚══════════════════════════════════════════╝"
echo ""

if [ ! -d "backend/node_modules" ]; then
  echo "📦 Installing backend dependencies..."
  cd backend && npm install && cd ..
fi

if [ ! -d "frontend/node_modules" ]; then
  echo "📦 Installing frontend dependencies..."
  cd frontend && npm install && cd ..
fi

if [ ! -d "node_modules" ]; then
  npm install
fi

echo "📦 Installing evacuation service Python dependencies..."
cd evacuation-service && pip install -r requirements.txt -q && cd ..

echo ""
echo "🚀 Starting all services:"
echo "   Node backend     → http://localhost:3001"
echo "   Flask evacuation → http://localhost:5000"
echo "   Frontend         → http://localhost:5173"
echo ""
echo "📋 Login: admin@hotel.com / password123"
echo "   Then go to Dispatcher Dashboard → Evacuation Map tab"
echo ""

npm run dev
