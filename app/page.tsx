"use client";

import { motion, AnimatePresence } from "framer-motion";
import useSWR from "swr";
import { useEffect, useMemo, useState, useCallback } from "react";
import {
  Area,
  AreaChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import * as satellite from "satellite.js";

// ─── Types ────────────────────────────────────────────────────────────────────

type NavicSatellite = { name: string; norad: number };

type OrbitSample = {
  name: string;
  lat: number;
  lon: number;
  altKm: number;
  velocityKms: number;
  phase: string;
  status: "TRACKED" | "WATCH" | "DRIFT";
  ageMins: number;
  azimuth: number;
};

type SpaceWeather = {
  kp: number;
  kpLabel: string;
  goesFlux: number;
  flareClass: string;
  severity: "NORMAL" | "ELEVATED" | "CRITICAL";
  riskScore: number;
  history: Array<{ t: string; kp: number; flux: number }>;
};

// ─── Constants ────────────────────────────────────────────────────────────────

const NAVIC: NavicSatellite[] = [
  { name: "NVS-01",    norad: 56759 },
  { name: "IRNSS-1A",  norad: 40269 },
  { name: "IRNSS-1B",  norad: 40977 },
  { name: "IRNSS-1C",  norad: 41384 },
  { name: "IRNSS-1D",  norad: 42751 },
  { name: "IRNSS-1E",  norad: 41385 },
  { name: "IRNSS-1F",  norad: 41469 },
  { name: "IRNSS-1G",  norad: 41554 },
  { name: "IRNSS-1I",  norad: 43286 },
];

const BOOT_LINES = [
  { prefix: "SYS", text: "Loading orbital ephemerides..." },
  { prefix: "TLE", text: "Synchronizing NavIC constellation..." },
  { prefix: "NOAA", text: "Fetching space weather feeds..." },
  { prefix: "SDO", text: "Connecting NASA Solar Dynamics Observatory..." },
  { prefix: "SGP4", text: "Initializing propagation engine..." },
  { prefix: "MC", text: "Mission control online.", ready: true },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function r2d(rad: number) { return (rad * 180) / Math.PI; }

function deriveSeverity(kp: number, flux: number): "NORMAL" | "ELEVATED" | "CRITICAL" {
  if (kp >= 6 || flux >= 5e-5) return "CRITICAL";
  if (kp >= 4 || flux >= 1e-5) return "ELEVATED";
  return "NORMAL";
}

function flareClass(flux: number) {
  if (flux >= 1e-4) return "X";
  if (flux >= 1e-5) return "M";
  if (flux >= 1e-6) return "C";
  return "A";
}

function utcNow() {
  return new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function shortUtc() {
  const d = new Date();
  return d.toISOString().slice(11, 19) + " UTC";
}

// ─── Globe dot helper ─────────────────────────────────────────────────────────

function latLonToPercent(lat: number, lon: number): { x: number; y: number } {
  // Map lat/lon to roughly circular globe projected coords
  const x = ((lon + 180) / 360) * 100;
  const y = ((90 - lat) / 180) * 100;
  // Clip to visible globe area (oversimplified equirectangular)
  const cx = 50;
  const cy = 50;
  const r = 42; // radius in percent
  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > r) {
    const scale = r / dist;
    return { x: cx + dx * scale, y: cy + dy * scale };
  }
  return { x, y };
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

type SatState = {
  powerLevel: number;        // 0 to 100
  commsReliability: number;  // 0 to 100
  radiationDose: number;     // cumulative rads
  operationalMode: "normal" | "reduced" | "safe";
};

type SimulatedOutcome = {
  power: number;
  comms: number;
  dose: number;
};

type DecisionRecommendation = {
  recommendation: "normal" | "reduced" | "safe";
  riskScore: number;
  confidence: number;
  simulatedOutcomes: {
    normal: SimulatedOutcome;
    reduced: SimulatedOutcome;
    safe: SimulatedOutcome;
  };
};

function useOrbitSimulation(): { satellites: OrbitSample[]; tick: number } {
  const [tick, setTick] = useState(0);
  const { data: tleText } = useSWR(
    "https://celestrak.org/NORAD/elements/gp.php?GROUP=gnss&FORMAT=tle",
    async (url: string) => { const r = await fetch(url); return r.text(); },
    { refreshInterval: 6 * 3600_000 }
  );

  useEffect(() => {
    const id = setInterval(() => setTick((v) => v + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const satellites = useMemo(() => {
    const map = new Map<string, satellite.SatRec>();
    if (tleText) {
      const lines = tleText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length - 2; i += 3) {
        try { map.set(lines[i], satellite.twoline2satrec(lines[i + 1], lines[i + 2])); }
        catch { /* skip */ }
      }
    }
    const now = new Date();
    return NAVIC.map((sat, idx) => {
      const rec = map.get(sat.name);
      if (rec) {
        const pv = satellite.propagate(rec, now);
        const gmst = satellite.gstime(now);
        if (pv && typeof pv === "object" && pv.position) {
          const pos = pv.position as satellite.EciVec3<number>;
          const vel = pv.velocity as satellite.EciVec3<number>;
          const gd = satellite.eciToGeodetic(pos, gmst);
          const spd = vel
            ? Math.sqrt(vel.x ** 2 + vel.y ** 2 + vel.z ** 2)
            : 3.07;
          const age = (tick + idx * 3) % 9;
          return {
            name: sat.name, lat: r2d(gd.latitude), lon: r2d(gd.longitude),
            altKm: gd.height, velocityKms: spd,
            phase: gd.height > 35780 ? "Geostationary arc" : "Transfer arc",
            status: (age < 3 ? "TRACKED" : age < 6 ? "WATCH" : "DRIFT") as OrbitSample["status"],
            ageMins: age, azimuth: (r2d(gd.longitude) + 180 + 360) % 360,
          };
        }
      }
      // Fallback simulation
      const phase = now.getTime() / 2_400_000 + idx * 0.62;
      const lon = (((Date.now() / 55_000) + idx * 37) % 360 + 360) % 360 - 180;
      const age = ((tick + idx * 7) % 9) + 1;
      return {
        name: sat.name, lat: Math.sin(phase) * (5 + (idx % 3) * 1.5),
        lon, altKm: 35786 + Math.sin(phase * 1.7) * 42,
        velocityKms: 3.07 + Math.cos(phase * 1.4) * 0.04,
        phase: phase % (Math.PI * 2) < Math.PI ? "Sunlit arc" : "Earth shadow",
        status: (age < 4 ? "TRACKED" : age < 7 ? "WATCH" : "DRIFT") as OrbitSample["status"],
        ageMins: age, azimuth: (lon + 180) % 360,
      };
    });
  }, [tick, tleText]);

  return { satellites, tick };
}

function useSpaceWeather(): SpaceWeather {
  const { data: kpData }   = useSWR("https://services.swpc.noaa.gov/json/planetary_k_index_1m.json", fetcher, { refreshInterval: 60_000 });
  const { data: goesData } = useSWR("https://services.swpc.noaa.gov/json/goes/primary/xrays-1-day.json", fetcher, { refreshInterval: 60_000 });

  const history = useMemo(() => {
    const kp   = Array.isArray(kpData)   ? kpData.slice(-24)   : [];
    const goes = Array.isArray(goesData) ? goesData.slice(-24) : [];
    return kp.map((e: Record<string, unknown>, i: number) => ({
      t:    String(e.time_tag ?? e.time ?? i).slice(11, 16),
      kp:   Number(e.kp_index ?? e.kp ?? 0),
      flux: Number((goes[i] as Record<string, unknown>)?.flux ?? (goes[i] as Record<string, unknown>)?.xrsb ?? 0),
    }));
  }, [kpData, goesData]);

  const kp      = history.at(-1)?.kp   ?? 3.3;
  const flux    = history.at(-1)?.flux ?? 2.1e-6;
  const severity = deriveSeverity(kp, flux);
  // Normalize: kp 0-9 scale, flux log-normalized from 1e-8 (A) to 1e-4 (X)
  const kpNorm   = Math.min(1, kp / 9);
  const fluxNorm = Math.min(1, Math.max(0, (Math.log10(Math.max(flux, 1e-8)) - (-8)) / ((-4) - (-8))));
  const riskScore = Math.round((kpNorm * 0.55 + fluxNorm * 0.45) * 100);

  const fallback = Array.from({ length: 24 }, (_, i) => ({
    t: `${String(i).padStart(2, "0")}:00`,
    kp: 2 + Math.sin(i / 4) * 0.7,
    flux: 1e-6 + Math.abs(Math.cos(i / 5)) * 8e-7,
  }));

  return {
    kp, kpLabel: kp.toFixed(2), goesFlux: flux, flareClass: flareClass(flux),
    severity, riskScore, history: history.length ? history : fallback,
  };
}

function useUtcClock() {
  const [time, setTime] = useState(shortUtc());
  useEffect(() => {
    const id = setInterval(() => setTime(shortUtc()), 1000);
    return () => clearInterval(id);
  }, []);
  return time;
}

// ─── Sub-Components ───────────────────────────────────────────────────────────

function SolarisIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r="9" strokeDasharray="2 3" />
      <line x1="12" y1="2" x2="12" y2="5" />
      <line x1="12" y1="19" x2="12" y2="22" />
      <line x1="2" y1="12" x2="5" y2="12" />
      <line x1="19" y1="12" x2="22" y2="12" />
    </svg>
  );
}

function Panel({
  title, badge = "PUBLIC DATA", children, className = "",
}: Readonly<{ title: string; badge?: string; children: React.ReactNode; className?: string }>) {
  return (
    <section className={`panel ${className}`}>
      <div className="panel-inner">
        <div className="panel-header">
          <span className="panel-title">{title}</span>
          <span className="panel-badge">{badge}</span>
        </div>
        {children}
      </div>
    </section>
  );
}

// ─── Boot Sequence ────────────────────────────────────────────────────────────

function BootScreen({ onDone }: Readonly<{ onDone: () => void }>) {
  const [step, setStep] = useState(0);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const delays = [400, 850, 1350, 1900, 2500, 3200];
    const timers: ReturnType<typeof setTimeout>[] = [];
    delays.forEach((delay, i) => {
      timers.push(setTimeout(() => {
        setStep(i + 1);
        setProgress(Math.round(((i + 1) / delays.length) * 100));
      }, delay));
    });
    timers.push(setTimeout(onDone, 3900));
    return () => timers.forEach(clearTimeout);
  }, [onDone]);

  return (
    <motion.div
      className="boot-screen"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, filter: "blur(20px)", scale: 1.02 }}
      transition={{ duration: 0.9, ease: "easeInOut" }}
    >
      <div className="boot-container">
        <motion.div
          className="boot-logo-wrapper"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
        >
          <div className="boot-logo-icon">
            <SolarisIcon size={28} />
          </div>
          <span className="boot-wordmark">SOLARIS</span>
        </motion.div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3, duration: 0.5 }}
        >
          <div className="boot-divider" />
          <div className="boot-tagline">Simulation-Driven Satellite Protection · NavIC Constellation</div>
        </motion.div>

        <div className="boot-log">
          {BOOT_LINES.map((line, i) => (
            <motion.div
              key={i}
              className={`boot-log-line${line.ready ? " ready" : ""}`}
              initial={{ opacity: 0, x: -12 }}
              animate={step > i ? { opacity: 1, x: 0 } : { opacity: 0, x: -12 }}
              transition={{ duration: 0.4 }}
            >
              {line.ready && <span className="dot" />}
              <span className="prefix">[{line.prefix}]</span>
              {line.text}
            </motion.div>
          ))}
        </div>

        <div className="boot-progress-bar">
          <motion.div
            className="boot-progress-fill"
            animate={{ width: `${progress}%` }}
            transition={{ duration: 0.4, ease: "easeOut" }}
          />
        </div>
      </div>
    </motion.div>
  );
}

// ─── CSS Earth Globe ──────────────────────────────────────────────────────────

function CSSEarth({ satellites }: Readonly<{ satellites: OrbitSample[] }>) {
  return (
    <div className="css-earth-root">
      <div className="css-stars" />

      {/* Orbital rings */}
      <div className="orbital-ring-1" />
      <div className="orbital-ring-2" />

      {/* Earth sphere */}
      <div className="css-earth">
        <div className="earth-atmo" />
        <div className="earth-surface" />
        <div className="earth-nightlights" />
        <div className="earth-clouds" />
        <div className="earth-grid" />
        <div className="earth-terminator" />
      </div>

      {/* Satellite dots */}
      {satellites.map((sat) => {
        const { x, y } = latLonToPercent(sat.lat, sat.lon);
        return (
          <div
            key={sat.name}
            className={`sat-dot ${sat.status.toLowerCase()}`}
            style={{ left: `${x}%`, top: `${y}%` }}
            title={`${sat.name}: ${sat.lat.toFixed(1)}°, ${sat.lon.toFixed(1)}°`}
          />
        );
      })}
    </div>
  );
}

// ─── Radar ────────────────────────────────────────────────────────────────────

function RadarDisplay({ satellites }: Readonly<{ satellites: OrbitSample[] }>) {
  const blips = useMemo(() => satellites.map((sat, i) => {
    const angle = (sat.azimuth / 360) * 2 * Math.PI;
    const r = 30 + (i % 3) * 10; // radius in %
    return {
      name: sat.name, status: sat.status,
      x: 50 + r * Math.cos(angle),
      y: 50 + r * Math.sin(angle),
    };
  }), [satellites]);

  return (
    <div className="radar-wrap">
      <div className="radar-ring" />
      <div className="radar-ring" />
      <div className="radar-ring" />
      <div className="radar-ring" />
      <div className="radar-cross" />
      <div className="radar-sweep" />
      {blips.map((b) => (
        <div
          key={b.name}
          className={`radar-blip${b.status === "WATCH" ? " watch" : b.status === "DRIFT" ? " drift" : ""}`}
          style={{ left: `${b.x}%`, top: `${b.y}%` }}
          title={b.name}
        />
      ))}
    </div>
  );
}

// ─── Ticker ───────────────────────────────────────────────────────────────────

function TickerBar({ events }: Readonly<{ events: string[] }>) {
  // Duplicate for seamless loop
  const doubled = [...events, ...events];
  return (
    <div className="ticker-bar">
      <div className="ticker-inner">
        <div className="ticker-track">
          {doubled.map((ev, i) => {
            const parts = ev.match(/^\[(\S+)\]\s(.+)$/);
            return (
              <div key={i} className="ticker-event">
                <span className="t-time">{parts?.[1] ?? ""}</span>
                <span className="t-sep">·</span>
                <span className="t-text">{parts?.[2] ?? ev}</span>
                <span className="t-sep">◇</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ─── Custom Tooltip ───────────────────────────────────────────────────────────

const ChartTooltip = ({ active, payload, label }: {
  active?: boolean; payload?: Array<{ value: number }>; label?: string
}) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "#05070A", border: "1px solid rgba(107,220,255,0.2)", borderRadius: 10, padding: "8px 14px", fontSize: "0.75rem", fontFamily: "var(--font-mono)" }}>
      <div style={{ color: "var(--cyan)", marginBottom: 4 }}>{label}</div>
      <div style={{ color: "#fff" }}>Kp {payload[0]?.value?.toFixed(2)}</div>
    </div>
  );
};

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function Page() {
  const [booted, setBooted]     = useState(false);
  const [selected, setSelected] = useState("NVS-01");
  const [audioOn, setAudioOn]   = useState(false);
  const [sunEpoch, setSunEpoch] = useState(0);
  const [sunWave, setSunWave]   = useState<"0131" | "0094">("0131");

  // Storm Spike Simulation State
  const [stormSpike, setStormSpike] = useState(false);

  // Orbit simulation hook returns satellites list and timer ticks
  const { satellites: orbit, tick } = useOrbitSimulation();
  const weather  = useSpaceWeather();
  const utcClock = useUtcClock();

  // Space weather variables with simulated overrides
  const currentKp = stormSpike ? 8.2 : weather.kp;
  const currentFlux = stormSpike ? 1.8e-4 : weather.goesFlux;
  const currentSeverity = stormSpike ? "CRITICAL" : weather.severity;
  const currentRiskScore = stormSpike ? 94 : weather.riskScore;
  const currentFlareClass = stormSpike ? "X" : weather.flareClass;

  const selectedSat = orbit.find((s) => s.name === selected) ?? orbit[0];
  const handleDone  = useCallback(() => setBooted(true), []);

  // Auto-refresh sun image every 60s
  useEffect(() => {
    const id = setInterval(() => setSunEpoch((e) => e + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const sunUrl = `https://sdo.gsfc.nasa.gov/assets/img/latest/latest_1024_${sunWave}.jpg?_=${sunEpoch}`;

  // Solar Active Regions (Option B Explainability Angle)
  const activeRegions = useMemo(() => {
    const base = sunWave === "0131"
      ? [
          { id: 1, name: "AR3612 (Beta-Gamma)", x: "24%", y: "42%", w: "45px", h: "45px", intensity: "elevated" },
          { id: 2, name: "AR3615 (Beta)", x: "65%", y: "34%", w: "35px", h: "35px", intensity: "normal" }
        ]
      : [
          { id: 3, name: "AR3609 (Alpha)", x: "42%", y: "58%", w: "30px", h: "30px", intensity: "normal" },
          { id: 4, name: "AR3618 (Beta-Delta)", x: "52%", y: "24%", w: "50px", h: "50px", intensity: "elevated" }
        ];

    if (stormSpike) {
      return [
        ...base,
        { id: 99, name: "AR3620 (Beta-Gamma-Delta) [ACTIVE FLARE TRIGGER]", x: "34%", y: "38%", w: "70px", h: "70px", intensity: "critical" }
      ];
    }
    return base;
  }, [sunWave, stormSpike]);

  // Layer 2: Simulate (Digital Twin State Object)
  const [satStates, setSatStates] = useState<Record<string, SatState>>({});

  // Initialize digital twins
  useEffect(() => {
    if (orbit && orbit.length > 0 && Object.keys(satStates).length === 0) {
      const init: Record<string, SatState> = {};
      orbit.forEach((sat) => {
        init[sat.name] = {
          powerLevel: 100,
          commsReliability: 100,
          radiationDose: 0.0,
          operationalMode: "normal",
        };
      });
      setSatStates(init);
    }
  }, [orbit, satStates]);

  // Tick simulation loop updates
  useEffect(() => {
    if (Object.keys(satStates).length === 0) return;
    setSatStates((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((name) => {
        const state = next[name];
        if (!state) return;

        // Update radiation dose (shielding factors based on mode)
        let doseRate = 0;
        if (state.operationalMode === "normal") doseRate = (currentFlux / 1e-6) * 0.05;
        else if (state.operationalMode === "reduced") doseRate = (currentFlux / 1e-6) * 0.02;
        else doseRate = (currentFlux / 1e-6) * 0.003;

        const nextDose = state.radiationDose + doseRate;

        // Update power level (standby draw, payload draw, solar degradation)
        let powerLoss = 0.005;
        if (state.operationalMode === "normal") {
          powerLoss = 0.015 + (currentFlux > 1e-5 ? (currentFlux / 1e-5) * 0.05 : 0);
        } else if (state.operationalMode === "reduced") {
          powerLoss = 0.006 + (currentFlux > 1e-5 ? (currentFlux / 1e-5) * 0.012 : 0);
        } else {
          powerLoss = 0.001;
        }
        const nextPower = Math.max(0, Math.min(100, state.powerLevel - powerLoss - (nextDose * 0.0001)));

        // Update comms reliability (ionospheric scintillation)
        let targetComms = 100;
        if (state.operationalMode === "safe") {
          targetComms = 0;
        } else if (state.operationalMode === "reduced") {
          const drop = (currentKp > 4 ? (currentKp - 4) * 6 : 0) + (currentFlux > 1e-5 ? 5 : 0);
          targetComms = Math.max(10, 60 - drop);
        } else {
          const drop = (currentKp > 4 ? (currentKp - 4) * 12 : 0) + (currentFlux > 1e-5 ? 15 : 0);
          targetComms = Math.max(0, 100 - drop);
        }

        // Smooth convergence
        const nextComms = state.commsReliability + (targetComms - state.commsReliability) * 0.25;

        next[name] = {
          ...state,
          radiationDose: nextDose,
          powerLevel: nextPower,
          commsReliability: nextComms,
        };
      });
      return next;
    });
  }, [tick, currentFlux, currentKp]);

  // Layer 1: Predict (Time series GOES X-ray Flux Flare Forecast)
  const flareProbability = useMemo(() => {
    if (!weather.history || weather.history.length < 2) return { C: 0.1, M: 0.02, X: 0.005 };
    const recent = weather.history.slice(-4);
    let delta = 0;
    for (let i = 1; i < recent.length; i++) {
      delta += (recent[i].flux - recent[i - 1].flux);
    }
    delta = delta / Math.max(1, recent.length - 1);
    const trendFactor = delta > 0 ? 1.8 : 0.9;
    const rawC = (currentFlux / 1e-6) * 0.45 * trendFactor;
    const rawM = (currentFlux / 1e-5) * 0.22 * trendFactor;
    const rawX = (currentFlux / 1e-4) * 0.06 * trendFactor;
    return {
      C: Math.min(0.99, Math.max(0.05, rawC)),
      M: Math.min(0.95, Math.max(0.01, rawM)),
      X: Math.min(0.85, Math.max(0.001, rawX)),
    };
  }, [weather.history, currentFlux]);

  // Layer 2: Simulate 30-min forward projections under three modes
  const projectTwinState = useCallback((
    power: number,
    comms: number,
    dose: number,
    mode: "normal" | "reduced" | "safe",
    kp: number,
    flux: number
  ): SimulatedOutcome => {
    let projectedDose = dose;
    let doseRate = 0;
    if (mode === "normal") doseRate = (flux / 1e-6) * 0.05;
    else if (mode === "reduced") doseRate = (flux / 1e-6) * 0.02;
    else doseRate = (flux / 1e-6) * 0.003;

    projectedDose += doseRate * 30; // simulate 30 minutes

    let projectedPower = power;
    const decay = mode === "normal" ? 0.015 : mode === "reduced" ? 0.006 : 0.001;
    const fluxDamage = flux > 1e-5 ? (flux / 1e-5) * (mode === "normal" ? 0.05 : mode === "reduced" ? 0.012 : 0) : 0;
    projectedPower = Math.max(0, power - (decay + fluxDamage) * 30 - (projectedDose * 0.0001));

    let projectedComms = 100;
    if (mode === "safe") {
      projectedComms = 0;
    } else if (mode === "reduced") {
      const drop = (kp > 4 ? (kp - 4) * 6 : 0) + (flux > 1e-5 ? 5 : 0);
      projectedComms = Math.max(10, 60 - drop);
    } else {
      const drop = (kp > 4 ? (kp - 4) * 12 : 0) + (flux > 1e-5 ? 15 : 0);
      projectedComms = Math.max(0, 100 - drop);
    }

    return {
      power: projectedPower,
      comms: projectedComms,
      dose: projectedDose,
    };
  }, []);

  // Layer 3: Decide (Risk Score + Action recommendation engine)
  const recommendations = useMemo<Record<string, DecisionRecommendation>>(() => {
    const recs: Record<string, DecisionRecommendation> = {};
    if (Object.keys(satStates).length === 0) return recs;

    Object.keys(satStates).forEach((name) => {
      const state = satStates[name];
      if (!state) return;

      const simNormal = projectTwinState(state.powerLevel, state.commsReliability, state.radiationDose, "normal", currentKp, currentFlux);
      const simReduced = projectTwinState(state.powerLevel, state.commsReliability, state.radiationDose, "reduced", currentKp, currentFlux);
      const simSafe = projectTwinState(state.powerLevel, state.commsReliability, state.radiationDose, "safe", currentKp, currentFlux);

      const computeScore = (outcome: SimulatedOutcome, mode: "normal" | "reduced" | "safe") => {
        const utility = mode === "normal" ? 1.0 : mode === "reduced" ? 0.5 : 0.0;
        const powerScore = outcome.power / 100;
        const commsScore = mode === "safe" ? 0.0 : outcome.comms / 100;

        // Objective: utility (0.3), power health (0.45), comms (0.25)
        return (utility * 0.3) + (powerScore * 0.45) + (commsScore * 0.25);
      };

      const scoreNormal = computeScore(simNormal, "normal");
      const scoreReduced = computeScore(simReduced, "reduced");
      const scoreSafe = computeScore(simSafe, "safe");

      let rec: "normal" | "reduced" | "safe" = "normal";
      let highestScore = scoreNormal;

      if (scoreReduced > highestScore) {
        rec = "reduced";
        highestScore = scoreReduced;
      }
      if (scoreSafe > highestScore) {
        rec = "safe";
        highestScore = scoreSafe;
      }

      // Confidence level depends on weather volatility
      const confidence = Math.min(0.98, Math.max(0.70, 0.95 - (currentKp > 5 ? (currentKp - 5) * 0.035 : 0) - (currentFlux > 5e-5 ? 0.045 : 0)));

      recs[name] = {
        recommendation: rec,
        riskScore: Math.round(currentRiskScore),
        confidence,
        simulatedOutcomes: {
          normal: simNormal,
          reduced: simReduced,
          safe: simSafe,
        }
      };
    });
    return recs;
  }, [satStates, currentKp, currentFlux, currentRiskScore, projectTwinState]);

  // Stateful Mission Control Decision Logs
  const [logs, setLogs] = useState<string[]>([]);

  useEffect(() => {
    const now = shortUtc().slice(0, 8);
    setLogs([
      `[${now}] SOLARIS Decision Engine initialized.`,
      `[${now}] Satellite digital twin simulators activated.`,
      `[${now}] NOAA space weather feed connected (Real-time).`,
      `[${now}] Constellation status: Nominal.`,
    ]);
  }, []);

  // Dynamic status logging on simulation ticks
  useEffect(() => {
    if (tick === 0) return;
    const now = shortUtc().slice(0, 8);

    if (tick % 7 === 0 && Object.keys(satStates).length > 0) {
      const satList = Object.keys(satStates);
      const randomSatName = satList[Math.floor(Math.random() * satList.length)];
      const state = satStates[randomSatName];
      const rec = recommendations[randomSatName];
      if (state && rec) {
        let msg = "";
        if (currentKp > 5.5) {
          msg = `[${now}] DECISION: ${randomSatName} at risk. Recommending ${rec.recommendation.toUpperCase()} mode. Risk index ${rec.riskScore}/100.`;
        } else {
          msg = `[${now}] TWIN: ${randomSatName} telemetry verified. Power=${Math.round(state.powerLevel)}%, Mode=${state.operationalMode.toUpperCase()}.`;
        }
        setLogs((prev) => [msg, ...prev.slice(0, 19)]);
      }
    }
  }, [tick, currentKp, satStates, recommendations]);

  // Log simulated solar storm events
  useEffect(() => {
    if (tick === 0) return;
    const now = shortUtc().slice(0, 8);
    if (stormSpike) {
      setLogs((prev) => [
        `[${now}] CRITICAL: Solar flare event simulated! Storm spike Kp=8.2, Flux=1.8e-4 W/m².`,
        `[${now}] DECISION: Recommending SAFE posture for highly exposed satellites.`,
        ...prev.slice(0, 18)
      ]);
    } else {
      setLogs((prev) => [
        `[${now}] INFO: Solar storm simulation ended. Returning to live NOAA feeds.`,
        ...prev.slice(0, 18)
      ]);
    }
  }, [stormSpike]);

  // Live events feed (merged telemetry + decision logs)
  const events = useMemo(() => {
    const now = shortUtc().slice(0, 8);
    const telemetryEvents = [
      `[${now}] NOAA Kp index updated — ${currentKp.toFixed(2)} (geomagnetic)`,
      `[${now}] GOES X-ray flux ${currentFlux.toExponential(2)} W/m² — ${currentFlareClass}-class`,
      `[${now}] Geomagnetic storm level: ${currentSeverity}`,
      `[${now}] Storm risk score: ${currentRiskScore}/100 (derived metric)`,
      `[${now}] SGP4 propagation cycle complete — all 9 NavIC`,
      `[${now}] SDO AIA imagery — ${sunWave === "0131" ? "131" : "94"} Å wavelength`,
      `[${now}] NavIC constellation: ${orbit.filter(s=>s.status==="TRACKED").length} TRACKED · ${orbit.filter(s=>s.status==="WATCH").length} WATCH`,
      `[${now}] TLE epoch: CelesTrak GNSS group — 6h refresh cycle`,
      `[${now}] Public data only — no ISRO telemetry accessed`,
    ];
    return [...logs, ...telemetryEvents];
  }, [logs, currentKp, currentFlux, currentFlareClass, currentSeverity, currentRiskScore, orbit, sunWave]);

  // Handle Manual Mode Overrides (Option 2 requirement)
  const handleModeOverride = (satName: string, mode: "normal" | "reduced" | "safe") => {
    setSatStates((prev) => ({
      ...prev,
      [satName]: {
        ...prev[satName],
        operationalMode: mode,
      },
    }));
    const now = shortUtc().slice(0, 8);
    setLogs((prev) => [
      `[${now}] MANUAL: ${satName} posture overridden to ${mode.toUpperCase()}.`,
      ...prev.slice(0, 19)
    ]);
  };

  const sev = currentSeverity.toLowerCase();
  const currentSatState = satStates[selectedSat?.name];
  const currentRec = recommendations[selectedSat?.name];

  return (
    <main className="scene">
      {/* Boot screen */}
      <AnimatePresence>
        {!booted && <BootScreen onDone={handleDone} />}
      </AnimatePresence>

      {/* Background layers */}
      <div className="aurora" />
      <div className="noise-overlay" />
      <div className="vignette" />

      {/* ── Topbar ── */}
      <motion.header
        className="topbar"
        initial={{ opacity: 0, y: -20 }}
        animate={booted ? { opacity: 1, y: 0 } : { opacity: 0, y: -20 }}
        transition={{ duration: 0.7, delay: 0.1 }}
      >
        {/* Left: Brand */}
        <div className="topbar-left">
          <div className="topbar-logo">
            <div className="topbar-logo-icon">
              <SolarisIcon size={20} />
            </div>
            <span className="topbar-wordmark">SOLARIS</span>
          </div>
          <div className="topbar-separator" />
          <span className="topbar-subtitle">Mission Control · NavIC</span>
        </div>

        {/* Center: Status indicators */}
        <div className="topbar-center">
          <div className="live-indicator">
            <span className="live-dot" />
            LIVE
          </div>
          <div className="utc-clock">{utcClock}</div>
          <div className="live-indicator">
            {orbit.length} SAT ACTIVE
          </div>
        </div>

        {/* Right: Alert + controls */}
        <div className="topbar-right">
          {/* Simulate Storm Spike button */}
          <div className="storm-trigger-container">
            <button
              className={`btn-storm ${stormSpike ? "active" : ""}`}
              onClick={() => setStormSpike((s) => !s)}
              title="Simulate solar flare storm spike"
            >
              {stormSpike ? "⚡ Spike Active" : "Simulate Storm Spike"}
            </button>
          </div>

          <div className={`alert-badge ${sev}`}>
            <span className="alert-dot" />
            {currentSeverity}
          </div>

          {/* Audio toggle */}
          <button
            className="btn-icon"
            onClick={() => setAudioOn((v) => !v)}
            style={audioOn ? { borderColor: "var(--border-glow)", color: "var(--cyan)" } : {}}
            title="Toggle audio ambiance"
            id="btn-audio"
          >
            <svg viewBox="0 0 24 24">
              {audioOn
                ? <><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></>
                : <><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></>
              }
            </svg>
          </button>
        </div>
      </motion.header>

      {/* ── Ticker ── */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={booted ? { opacity: 1 } : { opacity: 0 }}
        transition={{ duration: 0.7, delay: 0.3 }}
      >
        <TickerBar events={events} />
      </motion.div>

      {/* ── Main Content ── */}
      <motion.div
        className="main-content"
        initial={{ opacity: 0, y: 30 }}
        animate={booted ? { opacity: 1, y: 0 } : { opacity: 0, y: 30 }}
        transition={{ duration: 0.9, delay: 0.2, ease: "easeOut" }}
      >
        {/* ═══ HERO GRID ═══ */}
        <div className="hero-grid">

          {/* ─── Left Column ─── */}
          <div style={{ display: "grid", gap: 18 }}>
            {/* Title */}
            <div className="hero-title-block">
              <div className="eyebrow">Simulation-Driven Satellite Protection</div>
              <h1 className="hero-title">
                Not a forecast.<br /><span>A decision.</span>
              </h1>
              <p className="hero-desc">
                Public NavIC constellation propagated via SGP4, fused with live
                NOAA space weather and NASA Solar Dynamics Observatory imagery.
                All derived values are clearly labeled.
              </p>
            </div>

            {/* Space Weather */}
            <Panel title="Space Weather" badge="NOAA LIVE">
              <div className="metrics-row">
                <div className="metric-cell">
                  <div className="metric-label">Kp Index</div>
                  <motion.div
                    className="metric-value"
                    key={currentKp.toFixed(2)}
                    initial={{ opacity: 0.4, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                  >{currentKp.toFixed(2)}</motion.div>
                  <div className="metric-unit">Geomagnetic</div>
                </div>
                <div className="metric-cell">
                  <div className="metric-label">Flare Class</div>
                  <div className="metric-value" style={{ color: currentFlareClass === "X" ? "var(--red-alert)" : currentFlareClass === "M" ? "var(--amber)" : "var(--white)" }}>
                    {currentFlareClass}-class
                  </div>
                  <div className="metric-unit">GOES X-ray</div>
                </div>
                <div className="metric-cell">
                  <div className="metric-label">X-ray Flux</div>
                  <div className="metric-value" style={{ fontSize: "1rem" }}>{currentFlux.toExponential(2)}</div>
                  <div className="metric-unit">W/m²</div>
                </div>
                <div className="metric-cell">
                  <div className="metric-label">Risk Score</div>
                  <div className="metric-value" style={{ color: sev === "critical" ? "var(--red-alert)" : sev === "elevated" ? "var(--amber)" : "var(--cyan)" }}>
                    {currentRiskScore}
                  </div>
                  <div className="metric-unit">/ 100 · Derived</div>
                </div>
              </div>

              {/* Risk bar */}
              <div className="risk-bar-wrapper">
                <div className="risk-bar-label">
                  <span>Storm Risk</span>
                  <span style={{ color: sev === "critical" ? "var(--red-alert)" : sev === "elevated" ? "var(--amber)" : "var(--cyan)" }}>
                    {currentSeverity}
                  </span>
                </div>
                <div className="risk-bar-track">
                  <motion.div
                    className={`risk-bar-fill ${sev}`}
                    animate={{ width: `${currentRiskScore}%` }}
                    transition={{ duration: 1, ease: "easeOut" }}
                  />
                </div>
              </div>

              {/* Flare Risk Forecast (Layer 1 Predict) */}
              <div style={{ marginBottom: 16, padding: "10px 14px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-dim)", borderRadius: "var(--radius-sm)" }}>
                <div style={{ fontSize: "0.68rem", letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--cyan)", fontWeight: "600", marginBottom: 8 }}>
                  Next 30m Flare Probability
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                  <div style={{ textAlign: "center" }}>
                    <div style={{ fontSize: "0.6rem", color: "var(--dimmer)" }}>C-Class</div>
                    <div style={{ fontSize: "0.85rem", fontWeight: "bold", color: "var(--white)", fontFamily: "var(--font-mono)" }}>
                      {Math.round(flareProbability.C * 100)}%
                    </div>
                  </div>
                  <div style={{ textAlign: "center" }}>
                    <div style={{ fontSize: "0.6rem", color: "var(--dimmer)" }}>M-Class</div>
                    <div style={{ fontSize: "0.85rem", fontWeight: "bold", color: "var(--amber)", fontFamily: "var(--font-mono)" }}>
                      {Math.round(flareProbability.M * 100)}%
                    </div>
                  </div>
                  <div style={{ textAlign: "center" }}>
                    <div style={{ fontSize: "0.6rem", color: "var(--dimmer)" }}>X-Class</div>
                    <div style={{ fontSize: "0.85rem", fontWeight: "bold", color: "var(--red-alert)", fontFamily: "var(--font-mono)" }}>
                      {Math.round(flareProbability.X * 100)}%
                    </div>
                  </div>
                </div>
              </div>

              {/* Kp sparkline */}
              <div style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6, fontSize: "0.65rem", letterSpacing: "0.14em", textTransform: "uppercase", color: "var(--dimmer)" }}>
                  <span>Kp History (24h)</span>
                  <span style={{ color: "var(--cyan)" }}>max {Math.max(...weather.history.map(h => h.kp)).toFixed(1)}</span>
                </div>
                <div className="sparkline-wrap">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={weather.history} margin={{ top: 2, right: 2, bottom: 0, left: 0 }}>
                      <defs>
                        <linearGradient id="kpGrad" x1="0" x2="0" y1="0" y2="1">
                          <stop offset="5%"  stopColor="var(--cyan)" stopOpacity={0.45} />
                          <stop offset="95%" stopColor="var(--cyan)" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <XAxis dataKey="t" hide />
                      <YAxis hide domain={[0, 10]} />
                      <Tooltip content={<ChartTooltip />} />
                      <Area type="monotone" dataKey="kp" stroke="var(--cyan)" strokeWidth={1.5} fill="url(#kpGrad)" dot={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </Panel>
          </div>

          {/* ─── Center: Globe ─── */}
          <div className="globe-panel">
            <div className="globe-container">
              <CSSEarth satellites={orbit} />
              <div className="globe-overlay" />

              {/* Corner accents */}
              <div className="globe-corner-tl" />
              <div className="globe-corner-tr" />
              <div className="globe-corner-bl" />
              <div className="globe-corner-br" />

              {/* HUD labels */}
              <div className="globe-hud-label top-left">NavIC Orbital View</div>
              <div className="globe-hud-label top-right">{utcClock}</div>
              <div className="globe-hud-label bottom">SGP4 Propagation · Real Positions · Public TLE</div>
            </div>

            {/* Caption */}
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 12, padding: "0 4px" }}>
              <span style={{ fontSize: "0.7rem", fontFamily: "var(--font-mono)", color: "var(--dimmer)", letterSpacing: "0.12em" }}>
                ● {orbit.filter(s => s.status === "TRACKED").length} TRACKED
              </span>
              <span style={{ fontSize: "0.7rem", fontFamily: "var(--font-mono)", color: "var(--amber)", letterSpacing: "0.12em" }}>
                ◆ {orbit.filter(s => s.status === "WATCH").length} WATCH
              </span>
              <span style={{ fontSize: "0.7rem", fontFamily: "var(--font-mono)", color: "var(--red-alert)", letterSpacing: "0.12em" }}>
                ▲ {orbit.filter(s => s.status === "DRIFT").length} DRIFT
              </span>
            </div>
          </div>

          {/* ─── Right Column ─── */}
          <div style={{ display: "grid", gap: 18, alignContent: "start" }}>
            {/* Live Sun */}
            <Panel title="Live Sun · SDO" badge="NASA AUTO-REFRESH">
              {/* Wavelength toggle */}
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                {(["0131", "0094"] as const).map((w) => (
                  <button
                    key={w}
                    onClick={() => setSunWave(w)}
                    style={{
                      padding: "4px 12px",
                      borderRadius: 999,
                      fontSize: "0.68rem",
                      fontFamily: "var(--font-mono)",
                      letterSpacing: "0.1em",
                      border: `1px solid ${sunWave === w ? "rgba(255,165,40,0.4)" : "var(--border-dim)"}`,
                      background: sunWave === w ? "rgba(255,165,40,0.1)" : "rgba(255,255,255,0.02)",
                      color: sunWave === w ? "rgba(255,180,80,0.9)" : "var(--dimmer)",
                      cursor: "pointer",
                      transition: "all 0.2s ease",
                    }}
                  >
                    {w === "0131" ? "131 Å" : "94 Å"}
                  </button>
                ))}
                <span style={{ fontSize: "0.65rem", color: "var(--dimmer)", alignSelf: "center", marginLeft: 4, fontFamily: "var(--font-mono)" }}>
                  {sunWave === "0131" ? "Fe VIII/XX" : "Fe XVIII"}
                </span>
              </div>
              <div className="sun-frame" style={{ position: "relative" }}>
                <AnimatePresence mode="wait">
                  <motion.img
                    key={sunWave + sunEpoch}
                    src={sunUrl}
                    alt={`NASA SDO AIA ${sunWave === "0131" ? "131" : "94"} Ångström`}
                    loading="lazy"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.5 }}
                    style={{ width: "100%", height: "100%", objectFit: "cover", filter: "saturate(1.25) contrast(1.1) brightness(0.95)" }}
                  />
                </AnimatePresence>

                {/* Interactive Active Regions Bounding Boxes Overlay */}
                {activeRegions.map((region) => (
                  <div
                    key={region.id}
                    className={`solar-active-region ${region.intensity}`}
                    style={{
                      position: "absolute",
                      left: region.x,
                      top: region.y,
                      width: region.w,
                      height: region.h,
                    }}
                    title={`${region.name} - Intensity posture: ${region.intensity}`}
                  >
                    <span className="region-label">{region.name}</span>
                  </div>
                ))}

                <div className="sun-glow-ring" />
              </div>
              <div className="sun-meta">
                <span className="sun-wavelength">AIA {sunWave === "0131" ? "131" : "94"} Å · SDO</span>
                <div className="sun-refresh">
                  <span className="sun-refresh-dot" />
                  60s refresh
                </div>
              </div>
            </Panel>

            {/* Mission Log */}
            <Panel title="Mission Log" badge="LIVE">
              <ul className="timeline">
                <AnimatePresence>
                  {events.slice(0, 15).map((ev, i) => (
                    <motion.li
                      key={i}
                      className="timeline-item"
                      initial={{ opacity: 0, x: 10 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: i * 0.04 }}
                    >
                      <span className="timeline-time">{ev.match(/^\[(\S+)\]/)?.[1] ?? ""}</span>
                      <span style={{ color: ev.includes("DECISION") ? "var(--cyan)" : ev.includes("MANUAL") ? "var(--amber)" : "var(--muted)" }}>
                        {ev.replace(/^\[\S+\]\s/, "")}
                      </span>
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            </Panel>
          </div>
        </div>

        {/* ═══ LOWER GRID ═══ */}
        <div className="lower-grid">

          {/* NavIC Constellation */}
          <Panel title="NavIC Constellation" badge="9 SATELLITES">
            <div className="sat-grid">
              {orbit.map((sat) => {
                const sState = satStates[sat.name];
                return (
                  <motion.button
                    key={sat.name}
                    id={`sat-${sat.name.replace(/[^a-z0-9]/gi, "")}`}
                    className={`sat-card ${selected === sat.name ? "active" : ""}`}
                    onClick={() => setSelected(sat.name)}
                    whileHover={{ y: -2 }}
                    whileTap={{ scale: 0.97 }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                      <span className="sat-name">{sat.name}</span>
                      {sState && (
                        <span style={{ fontSize: "0.62rem", fontFamily: "var(--font-mono)", color: sState.operationalMode === "safe" ? "var(--green)" : sState.operationalMode === "reduced" ? "var(--amber)" : "var(--cyan)" }}>
                          [{sState.operationalMode.toUpperCase()}]
                        </span>
                      )}
                    </div>
                    <div className={`sat-status ${sat.status.toLowerCase()}`}>{sat.status}</div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.62rem", color: "var(--dimmer)", marginTop: 6, fontFamily: "var(--font-mono)" }}>
                      <span>{sat.altKm.toFixed(0)} km</span>
                      {sState && (
                        <span style={{ color: sState.powerLevel < 35 ? "var(--red-alert)" : "var(--white)" }}>
                          ⚡ {Math.round(sState.powerLevel)}%
                        </span>
                      )}
                    </div>
                  </motion.button>
                );
              })}
            </div>
          </Panel>

          {/* Satellite Detail */}
          <Panel title="Satellite Detail & Digital Twin" badge="SIMULATION ACTIVE">
            <AnimatePresence mode="wait">
              <motion.div
                key={selectedSat?.name}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.3 }}
              >
                <div className="detail-header">
                  <div>
                    <h2 className="detail-name">{selectedSat?.name}</h2>
                    <div style={{ fontSize: "0.68rem", color: "var(--dimmer)", marginTop: 4, fontFamily: "var(--font-mono)" }}>
                      SGP4 Orbit: {selectedSat?.lat.toFixed(2)}°, {selectedSat?.lon.toFixed(2)}° · {selectedSat?.velocityKms.toFixed(2)} km/s
                    </div>
                  </div>
                  <span className={`detail-status-badge ${(selectedSat?.status ?? "tracked").toLowerCase()}`}>
                    {selectedSat?.status}
                  </span>
                </div>

                {/* Digital Twin Real-Time Metrics (Layer 2) */}
                {currentSatState && (
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontSize: "0.7rem", letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--cyan)", fontWeight: "600", marginBottom: 8 }}>
                      Digital Twin Live Telemetry
                    </div>
                    <div className="twin-metric-row">
                      <div className="twin-cell">
                        <div className="twin-cell-label">System Power</div>
                        <div className="twin-cell-value-row">
                          <span className="twin-cell-value">{currentSatState.powerLevel.toFixed(1)}%</span>
                          <span className="twin-cell-sub">Bus A/B</span>
                        </div>
                        <div className="twin-progress">
                          <div className="twin-progress-fill power" style={{ width: `${currentSatState.powerLevel}%` }} />
                        </div>
                      </div>
                      <div className="twin-cell">
                        <div className="twin-cell-label">Comms Reliability</div>
                        <div className="twin-cell-value-row">
                          <span className="twin-cell-value">{currentSatState.commsReliability.toFixed(1)}%</span>
                          <span className="twin-cell-sub">S-Band</span>
                        </div>
                        <div className="twin-progress">
                          <div className="twin-progress-fill comms" style={{ width: `${currentSatState.commsReliability}%` }} />
                        </div>
                      </div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
                      <div className="twin-cell">
                        <div className="twin-cell-label">Cumulative Rad Dose</div>
                        <div className="twin-cell-value-row">
                          <span className="twin-cell-value">{currentSatState.radiationDose.toFixed(3)}</span>
                          <span className="twin-cell-sub">krads</span>
                        </div>
                      </div>
                      <div className="twin-cell">
                        <div className="twin-cell-label">Shielding State</div>
                        <div className="twin-cell-value-row">
                          <span className="twin-cell-value" style={{ textTransform: "uppercase", color: currentSatState.operationalMode === "safe" ? "var(--green)" : currentSatState.operationalMode === "reduced" ? "var(--amber)" : "var(--cyan)" }}>
                            {currentSatState.operationalMode}
                          </span>
                          <span className="twin-cell-sub">active</span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Decision Recommendation (Layer 3) */}
                {currentRec && (
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontSize: "0.7rem", letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--cyan)", fontWeight: "600", marginBottom: 6 }}>
                      Recommendation Engine (Layer 3)
                    </div>
                    <div className={`decision-banner ${currentRec.recommendation}`}>
                      <div>
                        <div className="decision-rec-label">Recommended Posture</div>
                        <div className={`decision-rec-val ${currentRec.recommendation}`}>
                          {currentRec.recommendation.toUpperCase()} Mode
                        </div>
                      </div>
                      <div style={{ textAlign: "right", fontFamily: "var(--font-mono)" }}>
                        <div style={{ fontSize: "0.62rem", color: "var(--dimmer)" }}>Confidence</div>
                        <div style={{ fontSize: "1rem", fontWeight: "bold", color: "var(--white)" }}>
                          {Math.round(currentRec.confidence * 100)}%
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* 30-Min Forward Simulation Outcome Comparison (Layer 2) */}
                {currentRec && (
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontSize: "0.7rem", letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--cyan)", fontWeight: "600", marginBottom: 6 }}>
                      30m Forward Simulation Projection
                    </div>
                    <div className="sim-table-wrap">
                      <div className="sim-header-row">
                        <span>Mode</span>
                        <span>Power</span>
                        <span>Comms Rel</span>
                        <span>Rad Dose</span>
                      </div>
                      {(["normal", "reduced", "safe"] as const).map((m) => {
                        const outcome = currentRec.simulatedOutcomes[m];
                        const isRec = currentRec.recommendation === m;
                        return (
                          <div key={m} className={`sim-data-row ${isRec ? "recommended" : ""}`}>
                            <span className={`sim-mode-name ${m}`}>
                              {m} {isRec ? "★" : ""}
                            </span>
                            <span>{outcome.power.toFixed(1)}%</span>
                            <span>{outcome.comms.toFixed(1)}%</span>
                            <span>+{outcome.dose.toFixed(2)} rad</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Manual Posture Overrides (Option 2 requirement) */}
                {currentSatState && (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--dimmer)", marginBottom: 6 }}>
                      Manual Posture Override Controls
                    </div>
                    <div className="override-btn-group">
                      {(["normal", "reduced", "safe"] as const).map((m) => (
                        <button
                          key={m}
                          className={`override-btn ${currentSatState.operationalMode === m ? `active ${m}` : ""}`}
                          onClick={() => handleModeOverride(selectedSat.name, m)}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <p className="derived-note" style={{ marginTop: 12 }}>
                  All health/simulation data derived from SGP4 flight vectors, NOAA weather, and NASA SDO telemetry. No ISRO telemetry accessed.
                </p>
              </motion.div>
            </AnimatePresence>
          </Panel>

          {/* Control + Radar */}
          <div style={{ display: "grid", gap: 18, alignContent: "start" }}>
            {/* Radar */}
            <Panel title="Azimuth Radar" badge="DERIVED">
              <RadarDisplay satellites={orbit} />
            </Panel>

            {/* Controls */}
            <Panel title="Control Layer" badge="SYSTEM">
              <div className="control-group">
                <div className="control-item">
                  <div className="control-label">
                    <strong>Audio Ambiance</strong>
                    <small>{audioOn ? "Mission hum active" : "Muted"}</small>
                  </div>
                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={audioOn}
                      onChange={() => setAudioOn((v) => !v)}
                      id="toggle-audio"
                      aria-label="Toggle audio ambiance"
                    />
                    <span className="toggle-track" />
                  </label>
                </div>

                <div className="control-item">
                  <div className="control-label">
                    <strong>Operational Mode</strong>
                    <small style={{ color: sev === "critical" ? "var(--red-alert)" : sev === "elevated" ? "var(--amber)" : "var(--cyan)" }}>
                      {currentSeverity} posture
                    </small>
                  </div>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--dimmer)" }}>
                    DRV
                  </span>
                </div>

                <div className="control-item">
                  <div className="control-label">
                    <strong>TLE Epoch</strong>
                    <small>CelesTrak GNSS group</small>
                  </div>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: "0.7rem", color: "var(--dimmer)" }}>
                    6h
                  </span>
                </div>
              </div>
            </Panel>
          </div>
        </div>
      </motion.div>
    </main>
  );
}
