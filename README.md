# Trinity Self-Funding Loop

Research that meters its own cost and ranks outputs by value per token-hour. Calibration - not confidence - is what gets funded.

## Run

```bash
cd backend && npm install && MOCK=1 npm run dev
curl -X POST localhost:4205/api/chamber/run -H 'content-type: application/json' -d '{"topic":"Cost of calibrated uncertainty"}'
curl localhost:4205/api/treasury
curl localhost:4205/api/treasury/break-even
```

## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/api/chamber/run` | Metered chamber |
| GET | `/api/treasury` | Balance, burn, runway |
| GET | `/api/treasury/break-even` | Break-even calculator |
| POST | `/api/treasury/credit` | Credit funds |
| GET | `/api/marketplace` | Listings |
| POST | `/api/marketplace/list` | List a program |
| POST | `/api/marketplace/buy` | Simulated sale |
| GET | `/api/metering/summary` | Cost summary |
