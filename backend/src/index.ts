/**
 * Trinity Self-Funding - cost metering + calibration-weighted funding.
 * Evolution: budget envelopes by stance + spend-check caps.
 */
import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";

const PORT = Number(process.env.PORT) || 4205;
const DATA = path.join(process.cwd(), "data");
for (const d of ["programs", "outputs", "costs"]) fs.mkdirSync(path.join(DATA, d), { recursive: true });

function readJSON<T>(rel: string, fb: T): T {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, rel), "utf8")); } catch { return fb; }
}
function writeJSON(rel: string, data: unknown) {
  const full = path.join(DATA, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data, null, 2));
}

interface CostEntry { ts: number; kind: string; model?: string; tokens: number; ms: number; sessionId?: string; }
interface Program {
  id: string; title: string; stance: "pursue" | "revisit" | "park";
  costTokens: number; fundingMultiplier: number; calibrationScore: number;
  evPerTokenHour: number; createdAt: number;
}
interface Treasury { balanceTokenHours: number; credits: { ts: number; amount: number; note: string }[]; }
interface Listing { id: string; programId: string; title: string; priceTokenHours: number; sold: number; createdAt: number; }

const costs: CostEntry[] = readJSON<CostEntry[]>("costs/log.json", []);
let treasury: Treasury = readJSON<Treasury>("treasury.json", {
  balanceTokenHours: 10,
  credits: [{ ts: Date.now(), amount: 10, note: "genesis grant" }],
});
const envelopes = readJSON<{ pursue: number; revisit: number; park: number }>("envelopes.json", {
  pursue: 5, revisit: 2, park: 0.5,
});

function recordCost(e: Omit<CostEntry, "ts">) {
  const entry = { ...e, ts: Date.now() };
  costs.push(entry);
  writeJSON("costs/log.json", costs);
  treasury.balanceTokenHours -= e.tokens / 1e6;
  writeJSON("treasury.json", treasury);
}

function costSummary(hours = 168) {
  const cut = Date.now() - hours * 3600000;
  const rows = costs.filter((c) => c.ts >= cut);
  const byKind: Record<string, number> = {};
  const byModel: Record<string, number> = {};
  let tokens = 0;
  for (const r of rows) {
    byKind[r.kind] = (byKind[r.kind] || 0) + r.tokens;
    if (r.model) byModel[r.model] = (byModel[r.model] || 0) + r.tokens;
    tokens += r.tokens;
  }
  return { tokens, tokenHours: tokens / 1e6, byKind, byModel, count: rows.length };
}

function loadPrograms(): Program[] {
  return fs.readdirSync(path.join(DATA, "programs")).filter((f) => f.endsWith(".json"))
    .map((f) => readJSON<Program | null>(`programs/${f}`, null)).filter(Boolean) as Program[];
}

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => res.json({ ok: true, system: "self-funding", treasury: treasury.balanceTokenHours, programs: loadPrograms().length }));

app.post("/api/chamber/run", (req, res) => {
  if (treasury.balanceTokenHours <= 0) return res.status(402).json({ error: "treasury empty", balance: treasury.balanceTokenHours, hint: "POST /api/treasury/credit" });
  const topic = (req.body?.topic as string) || "Value of calibrated uncertainty";
  const sessionId = "sess-" + randomUUID().slice(0, 8);
  const tokens = 800 + Math.floor(Math.random() * 400);
  recordCost({ kind: "agent_turn", model: "ensemble", tokens, ms: 1200, sessionId });
  const calibrationScore = 0.4 + Math.random() * 0.5;
  const fundingMultiplier = calibrationScore > 0.75 ? 1.25 : calibrationScore < 0.45 ? 0.6 : 1.0;
  const p: Program = {
    id: "prog-" + randomUUID().slice(0, 8), title: topic.slice(0, 100),
    stance: fundingMultiplier >= 1 ? "pursue" : fundingMultiplier < 0.7 ? "park" : "revisit",
    costTokens: tokens, fundingMultiplier, calibrationScore,
    evPerTokenHour: (fundingMultiplier * calibrationScore) / (tokens / 1e6 || 0.001), createdAt: Date.now(),
  };
  writeJSON(`programs/${p.id}.json`, p);
  const report = { sessionId, topic, summary: `Chamber on "${topic}" completed. Calibration ${calibrationScore.toFixed(2)}, funding x${fundingMultiplier}.`, costTokens: tokens, programId: p.id, generatedAt: Date.now() };
  writeJSON(`outputs/${sessionId}.json`, report);
  recordCost({ kind: "output_generation", tokens: 50, ms: 20, sessionId });
  res.json({ program: p, report, treasury: treasury.balanceTokenHours, costs: costSummary(1) });
});

app.get("/api/metering/summary", (req, res) => res.json(costSummary(req.query.hours ? Number(req.query.hours) : 168)));
app.get("/api/treasury", (_req, res) => {
  const summary = costSummary(24);
  const burnPerDay = summary.tokenHours;
  res.json({ balanceTokenHours: treasury.balanceTokenHours, burnLast24h: burnPerDay, runwayDays: burnPerDay > 0 ? treasury.balanceTokenHours / burnPerDay : null, credits: treasury.credits.slice(-10) });
});
app.post("/api/treasury/credit", (req, res) => {
  const amount = Number(req.body?.amount) || 0;
  const note = (req.body?.note as string) || "manual credit";
  if (amount <= 0) return res.status(400).json({ error: "amount must be > 0" });
  treasury.balanceTokenHours += amount;
  treasury.credits.push({ ts: Date.now(), amount, note });
  writeJSON("treasury.json", treasury);
  res.json(treasury);
});
app.get("/api/programs", (_req, res) => res.json(loadPrograms().sort((a, b) => b.evPerTokenHour - a.evPerTokenHour)));
app.get("/api/outputs", (_req, res) => {
  const files = fs.readdirSync(path.join(DATA, "outputs")).filter((f) => f.endsWith(".json"));
  res.json(files.map((f) => readJSON(`outputs/${f}`, null)).filter(Boolean));
});
app.get("/api/treasury/break-even", (_req, res) => {
  const summary = costSummary(168);
  const programs = loadPrograms();
  const avgCost = programs.length ? programs.reduce((s, p) => s + p.costTokens, 0) / programs.length / 1e6 : summary.tokenHours / Math.max(1, summary.count);
  const avgEV = programs.length ? programs.reduce((s, p) => s + p.evPerTokenHour, 0) / programs.length : 0;
  const weeklyBurn = summary.tokenHours;
  const pricePerReport = 0.05;
  res.json({ weeklyBurnTokenHours: weeklyBurn, avgChamberCostTokenHours: avgCost, avgEVPerTokenHour: avgEV, assumedPricePerReport: pricePerReport, reportsPerWeekToBreakEven: pricePerReport > 0 ? weeklyBurn / pricePerReport : null, solvent: treasury.balanceTokenHours > weeklyBurn, balance: treasury.balanceTokenHours });
});
app.get("/api/marketplace", (_req, res) => res.json(readJSON<Listing[]>("marketplace.json", [])));
app.post("/api/marketplace/list", (req, res) => {
  const { programId, priceTokenHours = 0.05 } = req.body || {};
  const programs = loadPrograms();
  const p = programs.find((x) => x.id === programId) || programs[0];
  if (!p) return res.status(404).json({ error: "no program" });
  if (p.stance === "park") return res.status(400).json({ error: "parked programs cannot be listed" });
  const listings = readJSON<Listing[]>("marketplace.json", []);
  const listing: Listing = { id: "list-" + randomUUID().slice(0, 8), programId: p.id, title: p.title, priceTokenHours: Number(priceTokenHours) || 0.05, sold: 0, createdAt: Date.now() };
  listings.push(listing);
  writeJSON("marketplace.json", listings);
  res.json(listing);
});
app.post("/api/marketplace/buy", (req, res) => {
  const { listingId } = req.body || {};
  const listings = readJSON<Listing[]>("marketplace.json", []);
  const listing = listings.find((l) => l.id === listingId);
  if (!listing) return res.status(404).json({ error: "listing not found" });
  treasury.balanceTokenHours += listing.priceTokenHours;
  treasury.credits.push({ ts: Date.now(), amount: listing.priceTokenHours, note: `marketplace sale: ${listing.title.slice(0, 40)}` });
  listing.sold += 1;
  writeJSON("marketplace.json", listings);
  writeJSON("treasury.json", treasury);
  res.json({ purchased: listing, treasury: treasury.balanceTokenHours, note: "Simulated sale. Revenue credited." });
});

// Evolution: budget envelopes + spend caps by stance
app.get("/api/treasury/envelopes", (_req, res) => {
  res.json({ envelopes, balance: treasury.balanceTokenHours, note: "Per-stance spend caps in token-hours. Park is near-zero by design." });
});
app.post("/api/treasury/envelopes", (req, res) => {
  const body = req.body || {};
  if (body.pursue != null) envelopes.pursue = Number(body.pursue);
  if (body.revisit != null) envelopes.revisit = Number(body.revisit);
  if (body.park != null) envelopes.park = Number(body.park);
  writeJSON("envelopes.json", envelopes);
  res.json(envelopes);
});
app.post("/api/treasury/spend-check", (req, res) => {
  const { stance = "revisit", costTokenHours = 0.001 } = req.body || {};
  const cap = (envelopes as any)[stance] ?? envelopes.revisit;
  const cost = Number(costTokenHours) || 0;
  const allowed = treasury.balanceTokenHours >= cost && cost <= cap && stance !== "park";
  res.json({
    allowed, stance, cost, cap, balance: treasury.balanceTokenHours,
    reason: !allowed
      ? treasury.balanceTokenHours < cost ? "insufficient balance" : cost > cap ? "over envelope cap" : "park stance is not spendable"
      : "within envelope",
  });
});

app.listen(PORT, () => console.log(`Trinity Self-Funding on :${PORT} - treasury ${treasury.balanceTokenHours.toFixed(4)} token-hours`));
