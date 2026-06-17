# SOLARIS

SOLARIS is a Next.js mission control dashboard for NavIC satellite monitoring and space-weather awareness.

## Tech Stack

- Next.js 15
- React 19
- TypeScript
- Framer Motion
- Recharts
- satellite.js

## Scripts

- `npm run dev` - start the local development server
- `npm run build` - build the app for production
- `npm run start` - run the production server
- `npm run lint` - run Next.js linting

## Local Setup

1. Install dependencies with `npm install`
2. Start the app with `npm run dev`
3. Open `http://localhost:3000`

## Notes

- Live NOAA and NASA endpoints are used for weather and solar imagery.
- The app is designed to run as a browser dashboard, not a native mobile app.
- If you deploy this to Vercel, set the project root to this folder and let Next.js handle the build.
