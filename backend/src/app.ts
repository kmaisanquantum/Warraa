// =============================================================================
// Warraa — Express App Bootstrap
// =============================================================================

import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { router } from './routes';

const app = express();

// ─── Security ─────────────────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGINS?.split(',') ?? '*' }));

// ─── Body parsing (preserve rawBody for webhook HMAC verification) ────────────
app.use(
  express.json({
    verify: (req: Request, _res, buf) => {
      (req as any).rawBody = buf.toString('utf8');
    },
  }),
);

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/v1', router);

// ─── 404 ──────────────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ success: false, error: 'Route not found' });
});

// ─── Global error handler ─────────────────────────────────────────────────────
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[unhandled]', err.message, err.stack);
  res.status(500).json({
    success: false,
    error: process.env.NODE_ENV === 'production'
      ? 'Internal server error'
      : err.message,
  });
});

const PORT = Number(process.env.PORT) || 4000;
app.listen(PORT, () => {
  console.info(`🚰 Warraa API running on port ${PORT} [${process.env.NODE_ENV ?? 'development'}]`);
});

export default app;
